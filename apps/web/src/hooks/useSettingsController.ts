import { skipToken, useMutation, useQuery } from "@tanstack/react-query";
import { useTranslations } from "@teak/i18n/react";
import { captureEvent } from "@teak/shared/analytics";
import { api } from "@teak/shared/appApi";
import { captureClientException } from "@teak/shared/clientTelemetry";
import type { Id } from "@teak/shared/model";
import { normalizeErrorClass } from "@teak/shared/telemetry";
import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { appMutation } from "@/lib/appQueries";
import { accountQueries } from "@/lib/queries/account";
import { dataQueries } from "@/lib/queries/data";
import { TOAST_IDS } from "../constants/toast";
import { reserveCheckoutTab } from "../lib/checkout-tab";
import type { ConnectionTarget } from "../lib/securitySessions";
import { ALL_SETTINGS_DATA, type SettingsData } from "../lib/settingsSections";
import { useDeviceSessions } from "./useDeviceSessions";
import { useServerErrors } from "./useServerErrors";

interface UseSettingsControllerOptions {
  /** What to load beyond the account. Everything when left out. */
  load?: SettingsData;
  onDeleteAccount: () => Promise<void>;
  /** `window.open` after an await is rejected by the popup blocker. */
  onDownloadFile?: (url: string) => Promise<unknown> | unknown;
  onOpenExternal: (url: string) => Promise<unknown> | unknown;
  onSignOut: () => Promise<void> | void;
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
  const user = useQuery(accountQueries.currentUser()).data;
  const [signOutLoading, setSignOutLoading] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const createCustomerPortal = useMutation(
    appMutation(api.billing.createCustomerPortal, { invalidates: "none" })
  ).mutateAsync;
  const keys = useQuery(
    accountQueries.apiKeys(load.apiKeys ? {} : skipToken)
  ).data;
  const createKey = useMutation(
    appMutation(api.apiKeys.createUserApiKey)
  ).mutateAsync;
  const revokeKey = useMutation(
    appMutation(api.apiKeys.revokeUserApiKey)
  ).mutateAsync;
  const rotateKey = useMutation(
    appMutation(api.apiKeys.rotateUserApiKey)
  ).mutateAsync;
  const revokeAllKeys = useMutation(
    appMutation(api.apiKeys.revokeAllUserApiKeys)
  ).mutateAsync;
  const connectionUserId = user?._id;
  const devices = useDeviceSessions(
    load.sessions ? connectionUserId : undefined
  );
  const revokeAuthkitSession = useMutation(
    appMutation(api.securitySessions.revokeAuthkitSession)
  ).mutateAsync;
  const revokeOtherAuthkitSessions = useMutation(
    appMutation(api.securitySessions.revokeOtherAuthkitSessions)
  ).mutateAsync;
  // Never signs out this device: the server skips the calling session.
  const handleRevokeOtherSessions = async () => {
    const result = await revokeOtherAuthkitSessions({});
    if (devices.isCurrentIdentity()) {
      await devices.refreshSessions();
    }
    return result;
  };
  const handleRevokeSession = async (sessionId: string, current: boolean) => {
    await revokeAuthkitSession({ sessionId });
    if (!devices.isCurrentIdentity()) {
      return;
    }
    if (current) {
      await onSignOut();
    } else {
      await devices.refreshSessions();
    }
  };
  const connectionIdentity = useMemo(
    () =>
      connectionUserId
        ? { key: connectionUserId, cacheKey: crypto.randomUUID() }
        : undefined,
    [connectionUserId]
  );
  const activeConnectionIdentity = useRef(connectionIdentity?.cacheKey);
  activeConnectionIdentity.current = connectionIdentity?.cacheKey;
  const disconnectConsent = useMutation(
    appMutation(api.workosConsents.disconnectConnection)
  ).mutateAsync;

  const exportState = useQuery(
    dataQueries.latestExport(load.exportState ? {} : skipToken)
  ).data;
  const startExportMutation = useMutation(
    appMutation(api.dataExport.startExport)
  ).mutateAsync;
  const cancelExportMutation = useMutation(
    appMutation(api.dataExport.cancelExport)
  ).mutateAsync;
  const getExportDownloadUrl = useMutation(
    appMutation(api.dataExport.getExportDownloadUrl, { invalidates: "none" })
  ).mutateAsync;

  const handleStartExport = async () => {
    captureEvent("export_started");
    try {
      const result = await startExportMutation({});
      if (!result.started && result.reason === "quota_exceeded") {
        throw new Error("Weekly export limit reached.");
      }
      if (!result.started && result.reason === "already_active") {
        throw new Error("An export is already in progress.");
      }
    } catch (error) {
      captureEvent("export_failed", {
        error_class: normalizeErrorClass(error),
      });
      captureClientException(error, { operation: "export.start" });
      throw error;
    }
  };

  const handleCancelExport = async (jobId: Id<"exportJobs">) => {
    await cancelExportMutation({ jobId });
  };

  const handleDownloadExport = async (jobId: Id<"exportJobs">) => {
    const result = await getExportDownloadUrl({ jobId });
    if (!result?.url) {
      throw new Error("Download is not available.");
    }
    captureEvent("export_completed");
    await (onDownloadFile ?? onOpenExternal)(result.url);
  };

  const handleCreateApiKey = (name?: string) =>
    createKey({ name: name?.trim() || "Default API key" });

  const handleRevokeApiKey = async (keyId: string) => {
    await revokeKey({ keyId });
  };

  const handleRevokeAllApiKeys = () => revokeAllKeys({});

  const handleRotateApiKey = (keyId: string) => rotateKey({ keyId });

  const handleRevokeOAuthConnection = async (target: ConnectionTarget) => {
    if (
      !connectionIdentity ||
      connectionIdentity.cacheKey !== activeConnectionIdentity.current
    ) {
      throw new Error("This account changed. Please try again.");
    }
    await disconnectConsent({ consentId: target.consentId });
  };

  // Opens Polar's portal in a new tab, as checkout does. The tab is opened
  // inside the click, before the portal link exists.
  const handleCreateCustomerPortal = async () => {
    const portalTab = reserveCheckoutTab({
      assign: (url) => {
        window.location.assign(url);
      },
      openWindow: (url, target) => window.open(url, target),
    });
    const toastId = toast.loading(t("openingPortal"), {
      id: TOAST_IDS.customerPortal,
    });

    try {
      const openedIn = await portalTab.navigate(() => createCustomerPortal({}));
      if (openedIn === "new-tab") {
        toast.success(t("portalOpened"), { id: toastId });
      } else {
        toast.dismiss(toastId);
      }
    } catch (error) {
      captureClientException(error, {
        operation: "billing.customer_portal",
      });
      toast.error(t("portalFailed"), { id: toastId });
    }
  };

  // A new attempt starts without the last one's error.
  const openDeleteDialog = (open: boolean) => {
    if (open) {
      setDeleteError(null);
    }
    setDeleteDialogOpen(open);
  };

  const handleDeleteAccount = async () => {
    setDeleteLoading(true);
    setDeleteError(null);

    try {
      await onDeleteAccount();
      setDeleteDialogOpen(false);
    } catch (error) {
      captureClientException(error, { operation: "account.delete" });
      setDeleteError(errors.message(error, t("deleteAccountFailed")));
    } finally {
      setDeleteLoading(false);
    }
  };

  const handleSignOut = async () => {
    setSignOutLoading(true);
    try {
      await onSignOut();
    } catch (error) {
      captureClientException(error, { operation: "auth.sign_out" });
      toast.error(t("signOutFailed"));
    } finally {
      setSignOutLoading(false);
    }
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
    hasPremium: user?.hasPremium,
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
