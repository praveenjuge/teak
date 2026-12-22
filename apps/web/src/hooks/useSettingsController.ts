import { useTranslations } from "@teak/i18n/react";
import { captureClientException } from "@teak/shared/clientTelemetry";
import { Effect } from "effect";
import { useState } from "react";
import { toast } from "@/components/ui/toast";
import { v1Mutation, v1PageItems } from "@/lib/appQueries";
import {
  skipToken,
  useInfiniteQuery,
  useMutation,
  useQuery,
} from "@/lib/appStore";
import { accountQueries } from "@/lib/queries/account";
import { dataQueries } from "@/lib/queries/data";
import { fire } from "@/lib/scoped";
import { TOAST_IDS } from "../constants/toast";
import { reserveCheckoutTab } from "../lib/checkout-tab";
import { ALL_SETTINGS_DATA, type SettingsData } from "../lib/settingsSections";

interface UseSettingsControllerOptions {
  load?: SettingsData;
  onSignOut: Effect.Effect<void, unknown>;
}

export function useSettingsController({
  load = ALL_SETTINGS_DATA,
  onSignOut,
}: UseSettingsControllerOptions) {
  const t = useTranslations("hooks.settings");
  const user = useQuery(accountQueries.me()).data;
  const [signOutLoading, setSignOutLoading] = useState(false);
  const createCustomerPortal = useMutation(
    v1Mutation("createBillingPortal", { invalidates: "none" })
  ).run;
  const keys = useQuery(
    accountQueries.apiKeys(load.apiKeys ? {} : skipToken)
  ).data;
  const sessions = useInfiniteQuery({
    ...accountQueries.sessions(load.sessions && user ? {} : skipToken),
    select: v1PageItems,
    throwOnError: false,
  });
  const exportState = useQuery(
    dataQueries.latestExport(load.exportState ? {} : skipToken)
  ).data;

  // Opens Polar's portal in a new tab, as checkout does. The tab is opened
  // inside the click, before the portal link exists.
  const handleCreateCustomerPortal = () => {
    const portalTab = reserveCheckoutTab({
      assign: (url) => {
        window.location.assign(url);
      },
      openWindow: (url, target) => window.open(url, target),
    });
    const toastId = toast.loading(t("openingPortal"), {
      id: TOAST_IDS.customerPortal,
    });
    return portalTab
      .navigate(Effect.map(createCustomerPortal({}), ({ url }) => url))
      .pipe(
        Effect.match({
          onFailure: (error) => {
            captureClientException(error, {
              operation: "billing.customer_portal",
            });
            toast.error(t("portalFailed"), { id: toastId });
          },
          onSuccess: (openedIn) => {
            if (openedIn === "new-tab") {
              toast.success(t("portalOpened"), { id: toastId });
            } else {
              toast.dismiss(toastId);
            }
          },
        })
      );
  };

  const handleSignOut = () => {
    setSignOutLoading(true);
    fire(
      onSignOut.pipe(
        Effect.catch((error) =>
          Effect.sync(() => {
            captureClientException(error, { operation: "auth.sign_out" });
            toast.error(t("signOutFailed"));
          })
        ),
        Effect.ensuring(Effect.sync(() => setSignOutLoading(false)))
      )
    );
  };

  return {
    cardCount: user?.cardCount ?? 0,
    email: user?.email,
    name: user?.name,
    exportState,
    handleCreateCustomerPortal,
    handleSignOut,
    hasPremium: user ? user.plan === "pro" : undefined,
    accountLoading: user === undefined,
    keys,
    sessions: user ? sessions.data : undefined,
    sessionsHasMore: Boolean(user) && sessions.hasNextPage,
    signOutLoading,
  };
}

export type { UseSettingsControllerOptions };
