import { skipToken, useMutation, useQuery } from "@tanstack/react-query";
import { useLocation } from "@tanstack/react-router";
import { useTranslations } from "@teak/i18n/react";
import { captureEvent } from "@teak/shared/analytics";
import { api } from "@teak/shared/appApi";
import { captureClientException } from "@teak/shared/clientTelemetry";
import { getPolarPlanIds } from "@teak/shared/polarPlans";
import { sanitizeExternalUrl } from "@teak/shared/utils/safeUrl";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import type { InboundEmailPanelProps } from "@/components/settings";
import type { PlanCheckout } from "@/components/settings/PlanSettings";
import { TOAST_IDS } from "@/constants/toast";
import {
  type LanguageSetting,
  useLanguageSetting,
} from "@/hooks/useLanguageSetting";
import { useSettingsController } from "@/hooks/useSettingsController";
import {
  deleteAccountAndLeave,
  LEAVE_AFTER_DELETION_URL,
} from "@/lib/accountDeletion";
import { appMutation } from "@/lib/appQueries";
import { reserveCheckoutTab } from "@/lib/checkout-tab";
import { accountQueries } from "@/lib/queries/account";
import {
  NO_SETTINGS_DATA,
  type SettingsData,
  settingsDataForPath,
} from "@/lib/settingsSections";
import { signOut } from "@/lib/sign-out-client";

interface SettingsContextValue {
  checkout: PlanCheckout;
  inboundEmail: InboundEmailPanelProps;
  language: LanguageSetting | null;
  settings: ReturnType<typeof useSettingsController>;
}

const SettingsContext = createContext<SettingsContextValue | null>(null);

export function useSettings(): SettingsContextValue {
  const value = useContext(SettingsContext);
  if (!value) {
    throw new Error("useSettings must be used inside SettingsProvider");
  }
  return value;
}

function useCheckout(hasPremium: boolean | undefined): PlanCheckout {
  const t = useTranslations("app.settings");
  const [loadingPlanId, setLoadingPlanId] = useState<string | null>(null);
  const checkoutOpenedRef = useRef(false);
  const createCheckoutLink = useMutation(
    appMutation(api.billing.createCheckoutLink, { invalidates: "none" })
  ).mutateAsync;

  useEffect(() => {
    if (!(hasPremium && checkoutOpenedRef.current)) {
      return;
    }
    checkoutOpenedRef.current = false;
    toast.success(t("welcomePro"));
  }, [hasPremium, t]);

  const onCheckout = async (planId: string) => {
    const checkoutTab = reserveCheckoutTab({
      assign: (url) => {
        window.location.assign(url);
      },
      openWindow: (url, target) => window.open(url, target),
    });
    captureEvent("checkout_started");
    setLoadingPlanId(planId);
    const toastId = toast.loading(t("openingCheckout"), {
      id: TOAST_IDS.checkoutOpen,
    });

    try {
      const openedIn = await checkoutTab.navigate(() =>
        createCheckoutLink({ productId: planId })
      );
      captureEvent("checkout_opened");
      checkoutOpenedRef.current = true;
      if (openedIn === "new-tab") {
        toast.success(t("checkoutNewTab"), { id: toastId });
      } else {
        toast.dismiss(toastId);
      }
    } catch (error) {
      captureClientException(error, {
        operation: "billing.create_checkout_link",
      });
      toast.error(t("checkoutFailed"), {
        id: toastId,
      });
    }
    setLoadingPlanId(null);
  };

  const planIds = getPolarPlanIds(
    process.env.NODE_ENV === "production" ? "production" : "development"
  );

  return {
    loadingPlanId,
    monthlyPlanId: planIds.monthly,
    onCheckout: (planId) => {
      void onCheckout(planId);
    },
    yearlyPlanId: planIds.yearly,
  };
}

/**
 * Loads each kind of data the first time a page shows it, then keeps it, so
 * moving between Settings pages doesn't reload what one already showed.
 */
function useSettingsDataToLoad(): SettingsData {
  const wanted = settingsDataForPath(
    useLocation({ select: (location) => location.pathname })
  );
  const [loaded, setLoaded] = useState(NO_SETTINGS_DATA);
  const kinds = Object.keys(loaded) as (keyof SettingsData)[];
  if (kinds.some((kind) => wanted[kind] && !loaded[kind])) {
    const next = { ...loaded };
    for (const kind of kinds) {
      next[kind] ||= wanted[kind];
    }
    setLoaded(next);
    return next;
  }
  return loaded;
}

export function SettingsProvider({ children }: { children: ReactNode }) {
  const t = useTranslations("app.settings");
  const deleteMyAccount = useMutation(
    appMutation(api.accountDeletion.deleteMyAccount)
  ).mutateAsync;
  const load = useSettingsDataToLoad();
  const inboundEmail = useQuery(
    accountQueries.inboundEmail(load.inboundEmail ? {} : skipToken)
  ).data;
  const enableInboundEmail = useMutation(
    appMutation(api.inbound.settings.enable)
  ).mutateAsync;
  const disableInboundEmail = useMutation(
    appMutation(api.inbound.settings.disable)
  ).mutateAsync;
  const language = useLanguageSetting();

  const settings = useSettingsController({
    load,
    onDeleteAccount: () =>
      deleteAccountAndLeave({
        deleteAccount: () => deleteMyAccount({}),
        leave: () => window.location.assign(LEAVE_AFTER_DELETION_URL),
        onDeleted: () => toast.success(t("deletionRequested")),
        signOut,
      }),
    onOpenExternal: (url) => {
      const safeUrl = sanitizeExternalUrl(url);
      if (!safeUrl) {
        throw new Error("Invalid portal URL");
      }
      window.location.assign(safeUrl);
    },
    onDownloadFile: (url) => {
      // Use an anchor click rather than window.open: the artifact is served
      // with Content-Disposition: attachment, and an anchor click is not
      // blocked by the popup blocker after an awaited action call.
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.rel = "noopener";
      anchor.target = "_blank";
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
    },
    onSignOut: signOut,
  });
  const checkout = useCheckout(settings.hasPremium);

  return (
    <SettingsContext.Provider
      value={{
        checkout,
        inboundEmail: {
          onDisable: () => disableInboundEmail({}),
          onEnable: () => enableInboundEmail({}),
          state: inboundEmail,
        },
        language,
        settings,
      }}
    >
      {children}
    </SettingsContext.Provider>
  );
}
