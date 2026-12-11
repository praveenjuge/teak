import type { V1Result } from "@teak/api/operations";
import { useIntlLocale, useTranslations } from "@teak/i18n/react";
import { formatBytes } from "@teak/shared/utils/formatBytes";
import { Effect } from "effect";
import { type ReactNode, useRef, useState } from "react";
import { Archive, CircleCheck } from "vadivam-react";
import { toast } from "@/components/ui/toast";
import { every, fire, useScoped } from "@/lib/scoped";
import { useHydratedNow } from "../../hooks/useHydratedNow";
import { useLocalDateFormat } from "../../hooks/useLocalDateFormat";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { formatCountdown } from "./importExportFormat";
import { SettingsRow, SettingsSection, SettingsTile } from "./SettingsSection";

export type ExportState = V1Result<"getLatestExport">;

type ExportJobStatus = NonNullable<ExportState["job"]>["status"];

interface ExportPanelProps {
  exportState: ExportState | null | undefined;
  isLoading: boolean;
  onCancelExport: (exportId: string) => Effect.Effect<void, unknown>;
  onDownloadExport: (exportId: string) => Effect.Effect<void, unknown>;
  onStartExport: () => Effect.Effect<void, unknown>;
}

const ACTIVE_STATUSES: ExportJobStatus[] = ["pending", "running"];

/**
 * "Cancel export" takes "Start export"'s place, so the second click of a
 * double-click would cancel the export it just started.
 */
export const CANCEL_AFTER_START_GUARD_MS = 1000;

const EXPIRY_FORMAT: Intl.DateTimeFormatOptions = {
  dateStyle: "medium",
  timeStyle: "short",
};

export function ExportPanel({
  exportState,
  isLoading,
  onCancelExport,
  onDownloadExport,
  onStartExport,
}: ExportPanelProps) {
  const t = useTranslations("settings.export");
  const tData = useTranslations("settings.data");
  const tFormat = useTranslations("settings.format");
  const locale = useIntlLocale();
  const formatDate = useLocalDateFormat(EXPIRY_FORMAT);
  const [isBusy, setIsBusy] = useState(false);
  const busyRef = useRef<boolean>(false);
  const startedAtRef = useRef(0);
  const hydratedNow = useHydratedNow();
  const [tickedNow, setNow] = useState<number | null>(null);
  const now = tickedNow ?? hydratedNow;

  const job = exportState?.job ?? null;
  const isActive = job ? ACTIVE_STATUSES.includes(job.status) : false;
  const canDownload = Boolean(job?.downloadUrl);
  const canStartNew = exportState?.canStartNew ?? false;
  const resetAt = exportState?.nextAvailableAt ?? 0;
  const remainingMs = now === null ? null : Math.max(0, resetAt - now);
  const quotaBlocked = !(isLoading || isActive || canDownload || canStartNew);

  useScoped(
    () =>
      quotaBlocked ? every(30_000, () => setNow(Date.now())) : Effect.void,
    [quotaBlocked]
  );

  const runAction = (
    action: () => Effect.Effect<void, unknown>,
    loadingMessage: string,
    successMessage: string,
    errorMessage: string
  ) => {
    if (busyRef.current) {
      return;
    }
    busyRef.current = true;
    setIsBusy(true);
    const toastId = toast.loading(loadingMessage);
    fire(
      action().pipe(
        Effect.match({
          onFailure: () => toast.error(errorMessage, { id: toastId }),
          onSuccess: () => toast.success(successMessage, { id: toastId }),
        }),
        Effect.ensuring(
          Effect.sync(() => {
            busyRef.current = false;
            setIsBusy(false);
          })
        )
      )
    );
  };

  const handleStart = () => {
    startedAtRef.current = Date.now();
    runAction(onStartExport, t("starting"), t("started"), t("startFailed"));
  };

  const handleCancel = () => {
    if (
      !job ||
      Date.now() - startedAtRef.current < CANCEL_AFTER_START_GUARD_MS
    ) {
      return;
    }
    runAction(
      () => onCancelExport(job.id),
      t("canceling"),
      t("canceled"),
      t("cancelFailed")
    );
  };

  const handleDownload = () => {
    if (!job) {
      return;
    }
    runAction(
      () => onDownloadExport(job.id),
      t("preparingDownload"),
      t("downloadReady"),
      t("downloadFailed")
    );
  };

  let activeTitle = t("preparing");
  let activeSubtitle = t("runsInBackground");
  if (job?.stage === "snapshotting" && typeof job.processedCount === "number") {
    activeTitle = t("snapshotting");
    activeSubtitle = t("snapshotProgress", { count: job.processedCount });
  } else if (job?.stage === "archiving") {
    activeTitle = t("archiving");
    activeSubtitle = t("zipping");
  }

  let idleCaption = t("quotaCaption");
  if (job?.status === "failed") {
    idleCaption = t("lastFailed");
  } else if (!canStartNew) {
    idleCaption = t("quotaUsed");
  }

  let action: ReactNode;
  let label: ReactNode = t("title");
  let description: ReactNode = null;
  let icon: ReactNode = <SettingsTile icon={Archive} />;
  let footnote: ReactNode = null;
  if (isLoading) {
    action = <Spinner className="text-muted-foreground" />;
  } else if (isActive) {
    action = (
      <Button
        disabled={isBusy}
        onClick={handleCancel}
        size="sm"
        variant="outline"
      >
        {isBusy ? <Spinner /> : t("cancelExport")}
      </Button>
    );
    icon = (
      <span className="flex size-7 shrink-0 items-center justify-center">
        <Spinner className="size-4" />
      </span>
    );
    label = activeTitle;
    description = activeSubtitle;
  } else if (canDownload && job) {
    action = (
      <Button disabled={isBusy} onClick={handleDownload} size="sm">
        {isBusy ? <Spinner /> : t("downloadArchive")}
      </Button>
    );
    icon = <SettingsTile icon={CircleCheck} tone="emerald" />;
    label = t("ready");
    description = (
      <span className="flex flex-wrap gap-x-2 [&>span+span]:before:mr-2 [&>span+span]:before:content-['·']">
        <span>{t("cardCount", { count: job.cardCount ?? 0 })}</span>
        {typeof job.sizeBytes === "number" ? (
          <span>{formatBytes(job.sizeBytes, locale)}</span>
        ) : null}
        {job.filesOmitted ? (
          <span title={t("filesOmittedTitle")}>
            {t("filesUnavailable", { count: job.filesOmitted })}
          </span>
        ) : null}
        {job.expiresAt && formatDate ? (
          <span>
            {t("availableUntil", { date: formatDate(job.expiresAt) })}
          </span>
        ) : null}
      </span>
    );
    // The weekly limit still applies while the archive waits to be
    // downloaded, so say when the next export can start.
    if (!canStartNew && formatDate) {
      footnote = t("nextAvailable", { date: formatDate(resetAt) });
    } else if (canStartNew) {
      footnote = t("quotaCaption");
    }
  } else {
    action = canStartNew ? (
      <Button
        disabled={isBusy}
        onClick={handleStart}
        size="sm"
        variant="outline"
      >
        {isBusy ? <Spinner /> : t("startExport")}
      </Button>
    ) : (
      <Button
        disabled
        size="sm"
        title={
          formatDate
            ? t("nextAvailable", { date: formatDate(resetAt) })
            : undefined
        }
        variant="secondary"
      >
        {t("availableIn", {
          // The server's clock differs from the browser's, so the countdown
          // waits for hydration.
          countdown:
            remainingMs === null ? "…" : formatCountdown(remainingMs, tFormat),
        })}
      </Button>
    );
    description = idleCaption;
  }

  return (
    <SettingsSection id="export" layout="list" title={tData("exportTitle")}>
      <div aria-live="polite">
        <SettingsRow
          action={action}
          description={description}
          icon={icon}
          label={label}
        />
        {footnote ? (
          <p className="text-muted-foreground border-t px-4 py-2.5 text-[13px] leading-5">
            {footnote}
          </p>
        ) : null}
      </div>
    </SettingsSection>
  );
}
