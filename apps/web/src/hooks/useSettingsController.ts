import { useTranslations } from "@teak/i18n/react";
import { captureEvent } from "@teak/shared/analytics";
import { captureClientException } from "@teak/shared/clientTelemetry";
import { normalizeErrorClass } from "@teak/shared/telemetry";
import { Data, Effect } from "effect";
import { useMemo, useRef, useState } from "react";
import { toast } from "@/components/ui/toast";
import { v1Mutation } from "@/lib/appQueries";
import { skipToken, useMutation, useQuery } from "@/lib/appStore";
import { accountQueries } from "@/lib/queries/account";
import { dataQueries } from "@/lib/queries/data";
import { fire } from "@/lib/scoped";
import { TOAST_IDS } from "../constants/toast";
import { reserveCheckoutTab } from "../lib/checkout-tab";
import type { ConnectionTarget } from "../lib/securitySessions";
import { ALL_SETTINGS_DATA, type SettingsData } from "../lib/settingsSections";
import { useDeviceSessions } from "./useDeviceSessions";
import { useServerErrors } from "./useServerErrors";

/** The export has no download link (yet). */
export class ExportUnavailable extends Data.TaggedError("ExportUnavailable") {
  override readonly message = "Download is not available.";
}

/** The account changed while a disconnect was on its way. */
export class AccountChanged extends Data.TaggedError("AccountChanged") {
  override readonly message = "This account changed. Please try again.";
}

interface UseSettingsControllerOptions {
  /** What to load beyond the account. Everything when left out. */
  load?: SettingsData;
  onDeleteAccount: Effect.Effect<void, unknown>;
  /** `window.open` after an await is rejected by the popup blocker. */
  onDownloadFile?: (url: string) => void;
  onOpenExternal: (url: string) => void;
  onSignOut: Effect.Effect<void, unknown>;
}

export function useSettingsController({
  load = ALL_SETTINGS_DATA,
  onDeleteAccount,
  onDownloadFile,
  onOpenExternal,
  onSignOut,
}: UseSettingsControllerOptions) {
  const t = useTranslations("hooks.settings");
  const errors = useServerErrors();
  const user = useQuery(accountQueries.me()).data;
  const [signOutLoading, setSignOutLoading] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const createCustomerPortal = useMutation(
    v1Mutation("createBillingPortal", { invalidates: "none" })
  ).run;
  const keys = useQuery(
    accountQueries.apiKeys(load.apiKeys ? {} : skipToken)
  ).data;
  const createKey = useMutation(v1Mutation("createApiKey")).run;
  const revokeKey = useMutation(v1Mutation("revokeApiKey")).run;
  const rotateKey = useMutation(v1Mutation("rotateApiKey")).run;
  const revokeAllKeys = useMutation(v1Mutation("revokeAllApiKeys")).run;
  const connectionUserId = user?.id;
  const devices = useDeviceSessions(
    load.sessions ? connectionUserId : undefined
  );
  const revokeAuthkitSession = useMutation(v1Mutation("revokeSession")).run;
  const revokeOtherAuthkitSessions = useMutation(
    v1Mutation("revokeOtherSessions")
  ).run;
  // Never signs out this device: the server skips the calling session.
  const handleRevokeOtherSessions = () =>
    revokeOtherAuthkitSessions({}).pipe(
      Effect.tap(() =>
        devices.isCurrentIdentity() ? devices.refreshSessions() : Effect.void
      )
    );
  const handleRevokeSession = (sessionId: string, current: boolean) =>
    revokeAuthkitSession({ params: { sessionId } }).pipe(
      Effect.andThen(
        Effect.suspend(() => {
          if (!devices.isCurrentIdentity()) {
            return Effect.void;
          }
          return current ? onSignOut : devices.refreshSessions();
        })
      )
    );
  const connectionIdentity = useMemo(
    () =>
      connectionUserId
        ? { key: connectionUserId, cacheKey: crypto.randomUUID() }
        : undefined,
    [connectionUserId]
  );
  const activeConnectionIdentity = useRef(connectionIdentity?.cacheKey);
  activeConnectionIdentity.current = connectionIdentity?.cacheKey;
  const disconnectConsent = useMutation(v1Mutation("disconnectConnection")).run;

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

  const handleCreateApiKey = (name?: string) =>
    createKey({ body: { name: name?.trim() || "Default API key" } });

  const handleRevokeApiKey = (keyId: string) =>
    Effect.asVoid(revokeKey({ params: { keyId } }));

  const handleRevokeAllApiKeys = () => revokeAllKeys({});

  const handleRotateApiKey = (keyId: string) =>
    rotateKey({ params: { keyId } });

  const handleRevokeOAuthConnection = (target: ConnectionTarget) =>
    Effect.suspend(() =>
      connectionIdentity &&
      connectionIdentity.cacheKey === activeConnectionIdentity.current
        ? Effect.asVoid(
            disconnectConsent({ params: { consentId: target.consentId } })
          )
        : Effect.fail(new AccountChanged())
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

  // A new attempt starts without the last one's error.
  const openDeleteDialog = (open: boolean) => {
    if (open) {
      setDeleteError(null);
    }
    setDeleteDialogOpen(open);
  };

  const handleDeleteAccount = () =>
    Effect.suspend(() => {
      setDeleteLoading(true);
      setDeleteError(null);
      return onDeleteAccount;
    }).pipe(
      Effect.match({
        onFailure: (error) => {
          captureClientException(error, { operation: "account.delete" });
          setDeleteError(errors.message(error, t("deleteAccountFailed")));
        },
        onSuccess: () => setDeleteDialogOpen(false),
      }),
      Effect.ensuring(Effect.sync(() => setDeleteLoading(false)))
    );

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
    deleteDialogError: deleteError,
    deleteDialogOpen,
    deleteLoading,
    email: user?.email,
    name: user?.name,
    exportState,
    handleCancelExport,
    handleCreateApiKey,
    handleCreateCustomerPortal,
    handleDeleteAccount,
    handleDownloadExport,
    handleRevokeAllApiKeys,
    handleRevokeApiKey,
    handleRevokeOAuthConnection,
    handleRotateApiKey,
    handleSignOut,
    handleStartExport,
    hasPremium: user ? user.plan === "pro" : undefined,
    accountLoading: user === undefined,
    keys,
    connectionIdentity,
    ...devices,
    handleRevokeOtherSessions,
    handleRevokeSession,
    setDeleteDialogOpen: openDeleteDialog,
    setDeleteError,
    signOutLoading,
  };
}

export type { UseSettingsControllerOptions };
