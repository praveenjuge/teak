import { useTranslations } from "@teak/i18n/react";
import { captureEvent } from "@teak/shared/analytics";
import { captureClientException } from "@teak/shared/clientTelemetry";
import { normalizeErrorClass } from "@teak/shared/telemetry";
import { Data, Effect } from "effect";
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

export class ExportUnavailable extends Data.TaggedError("ExportUnavailable") {
  override readonly message = "Download is not available.";
}

interface UseSettingsControllerOptions {
  load?: SettingsData;
  onDownloadFile?: (url: string) => void;
  onOpenExternal: (url: string) => void;
  onSignOut: Effect.Effect<void, unknown>;
}

export function useSettingsController({
  load = ALL_SETTINGS_DATA,
  onDownloadFile,
  onOpenExternal,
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
  const startExportMutation = useMutation(v1Mutation("startExport")).run;
  const cancelExportMutation = useMutation(v1Mutation("cancelExport")).run;
  const getExportDownloadUrl = useMutation(
    v1Mutation("getExportDownloadUrl", { invalidates: "none" })
  ).run;

  const handleStartExport = () => {
    captureEvent("export_started");
    // A spent weekly quota (429) or a running export (409) fails.
    return startExportMutation({}).pipe(
      Effect.tapError((error) =>
        Effect.sync(() => {
          captureEvent("export_failed", {
            error_class: normalizeErrorClass(error),
          });
          captureClientException(error, { operation: "export.start" });
        })
      ),
      Effect.asVoid
    );
  };

  const handleCancelExport = (exportId: string) =>
    Effect.asVoid(cancelExportMutation({ params: { exportId } }));

  const handleDownloadExport = (exportId: string) =>
    getExportDownloadUrl({ params: { exportId } }).pipe(
      Effect.flatMap(({ url }) =>
        url
          ? Effect.try({
              try: () => {
                captureEvent("export_completed");
                (onDownloadFile ?? onOpenExternal)(url);
              },
              catch: (error) => error,
            })
          : Effect.fail(new ExportUnavailable())
      )
    );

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
    handleCancelExport,
    handleCreateCustomerPortal,
    handleDownloadExport,
    handleSignOut,
    handleStartExport,
    hasPremium: user ? user.plan === "pro" : undefined,
    accountLoading: user === undefined,
    keys,
    sessions: user ? sessions.data : undefined,
    sessionsHasMore: Boolean(user) && sessions.hasNextPage,
    signOutLoading,
  };
}

export type { UseSettingsControllerOptions };
