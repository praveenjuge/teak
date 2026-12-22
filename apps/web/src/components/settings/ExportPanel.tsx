import type { V1Result } from "@teak/api/operations";
import { useIntlLocale, useTranslations } from "@teak/i18n/react";
import { formatBytes } from "@teak/shared/utils/formatBytes";
import { Effect, Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { useRef, useState } from "react";
import { Archive, CircleCheck } from "vadivam";
import { toast } from "@/components/ui/toast";
import { every, fire, useScoped } from "@/lib/scoped";
import { useHydratedNow } from "../../hooks/useHydratedNow";
import { useLocalDateFormat } from "../../hooks/useLocalDateFormat";
import { buttonVariants } from "../ui/buttonVariants";
import { EffectView } from "../ui/EffectView";
import { Icon } from "../ui/Icon";
import { spinner } from "../ui/parts";
import { formatCountdown } from "./importExportFormat";
import { SettingsSection } from "./SettingsSection";
import { dataRow } from "./settingsView";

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

  const ui = useTranslations("ui");
  const available = formatDate
    ? t("nextAvailable", { date: formatDate(resetAt) })
    : null;
  const ready = canDownload && job && !isActive && !isLoading ? job : null;
  const status = () => {
    if (isLoading) {
      return "loading" as const;
    }
    if (isActive) {
      return "cancel" as const;
    }
    if (ready) {
      return "download" as const;
    }
    return canStartNew ? ("start" as const) : ("blocked" as const);
  };
  const labels = {
    loading: ui("loading"),
    cancel: t("cancelExport"),
    download: t("downloadArchive"),
    start: t("startExport"),
    blocked: t("availableIn", {
      countdown:
        remainingMs === null ? "…" : formatCountdown(remainingMs, tFormat),
    }),
  };
  const mode = status();
  const idleTitle = ready ? t("ready") : t("title");
  const actions = {
    start: handleStart,
    cancel: handleCancel,
    download: handleDownload,
  };
  return (
    <SettingsSection id="export" layout="list" title={tData("exportTitle")}>
      <EffectView
        component={ExportView}
        onEmit={({ action }) => {
          if (action === mode) {
            actions[action]();
          }
        }}
        props={{
          mode,
          busy: isBusy,
          loading: labels.loading,
          action: labels[mode],
          title: mode === "cancel" ? activeTitle : idleTitle,
          description: mode === "cancel" ? activeSubtitle : idleCaption,
          available,
          details: ready
            ? {
                count: t("cardCount", { count: ready.cardCount ?? 0 }),
                size:
                  typeof ready.sizeBytes === "number"
                    ? formatBytes(ready.sizeBytes, locale)
                    : null,
                omitted: ready.filesOmitted
                  ? t("filesUnavailable", { count: ready.filesOmitted })
                  : null,
                hint: t("filesOmittedTitle"),
                expires:
                  ready.expiresAt && formatDate
                    ? t("availableUntil", { date: formatDate(ready.expiresAt) })
                    : null,
                note: canStartNew ? t("quotaCaption") : available,
              }
            : null,
        }}
      />
    </SettingsSection>
  );
}

const Action = Schema.TaggedStruct("Activated", {
  action: Schema.Literals(["cancel", "start", "download"]),
});
const text = Schema.NullOr(Schema.String);
const ExportView = Html.component({
  name: "ExportPanel",
  model: Schema.Struct({}),
  message: Action,
  events: Action,
  props: Schema.Struct({
    mode: Schema.Literals([
      "cancel",
      "download",
      "loading",
      "start",
      "blocked",
    ]),
    busy: Schema.Boolean,
    loading: Schema.String,
    action: Schema.String,
    title: Schema.String,
    description: Schema.String,
    available: text,
    details: Schema.NullOr(
      Schema.Struct({
        count: Schema.String,
        size: text,
        omitted: text,
        hint: Schema.String,
        expires: text,
        note: text,
      })
    ),
  }),
}).make({
  init: () => ({}),
  update: ($, message) => $.emit(message),
  view: (h) => {
    const { mode, busy, loading, details, available } = h.props;
    const button = h.button
      .attrs({ type: "button", "data-slot": "button" })
      .disabled(busy || mode === "blocked")
      .class(
        buttonVariants({
          size: "sm",
          variant: (
            {
              download: "default",
              blocked: "secondary",
              loading: "outline",
              start: "outline",
              cancel: "outline",
            } as const
          )[mode],
        })
      );
    const action = () => {
      if (mode === "loading") {
        return spinner(h, loading);
      }
      if (mode === "blocked") {
        return (available ? button.attr("title", available) : button).children(
          h.props.action
        );
      }
      return button
        .on("click", Action.make({ action: mode }))
        .children(busy ? spinner(h, loading) : h.props.action);
    };
    const icon = h.span
      .class(
        "flex size-7 shrink-0 items-center justify-center rounded-lg",
        details
          ? "bg-emerald-500 text-white"
          : mode !== "cancel" && "bg-muted text-muted-foreground"
      )
      .children(
        mode === "cancel"
          ? spinner(h, loading)
          : Icon(h, details ? CircleCheck : Archive, { class: "size-4" })
      );
    const description = details
      ? h.span
          .class(
            "flex flex-wrap gap-x-2 [&>span+span]:before:mr-2 [&>span+span]:before:content-['·']"
          )
          .children(
            h.span.children(details.count),
            details.size && h.span.children(details.size),
            details.omitted &&
              h.span.attr("title", details.hint).children(details.omitted),
            details.expires && h.span.children(details.expires)
          )
      : mode !== "loading" && h.props.description;
    return h.div.attr("aria-live", "polite").children(
      dataRow(h, {
        icon,
        label: h.props.title,
        description,
        action: action(),
      }),
      details?.note &&
        h.p
          .class(
            "text-muted-foreground border-t px-4 py-2.5 text-[13px] leading-5"
          )
          .children(details.note)
    );
  },
});
