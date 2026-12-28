import type { V1Result } from "@teak/api/operations";
import { captureEvent } from "@teak/shared/telemetry/analytics";
import { captureClientException } from "@teak/shared/telemetry/clientTelemetry";
import { normalizeErrorClass } from "@teak/shared/telemetry/telemetry";
import { formatBytes } from "@teak/shared/utils/formatBytes";
import { Data, Effect, Layer, Schema } from "effect";
import * as Command from "effect/ui/Command";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as UiSchema from "effect/ui/UiSchema";
import { Archive, CircleCheck } from "vadivam";
import { v1Mutation } from "@/lib/appQueries";
import { dataOf } from "@/lib/appStore/store";
import { detached, shareQuery, writer } from "@/lib/appStore/ui";
import { clock } from "@/lib/clock";
import { downloadFile } from "@/lib/downloadFile";
import { currentTranslations, I18n, type Translations } from "@/lib/i18n";
import { dataQueries } from "@/lib/queries/data";
import { buttonVariants } from "../ui/buttonVariants";
import { Icon } from "../ui/Icon";
import { spinner } from "../ui/parts";
import { toast } from "../ui/toast";
import { formatCountdown } from "./importExportFormat";
import { dataRow, settingsList } from "./settingsView";
import "@/lib/settingsEnglish";

/**
 * "Cancel export" takes "Start export"'s place, so the second click of a
 * double-click would cancel the export it just started.
 */
export const CANCEL_AFTER_START_GUARD_MS = 1000;

export const LatestExport = shareQuery(
  "LatestExport",
  dataQueries.latestExport()
);

type ExportJob = NonNullable<V1Result<"getLatestExport">["job"]>;

class ExportUnavailable extends Data.TaggedError("ExportUnavailable") {
  override readonly message = "Download is not available.";
}

const Action = Schema.Literals(["cancel", "download", "start"]);
type Action = typeof Action.Type;

const Message = UiSchema.TaggedEnum({
  Clicked: { action: Action },
  Finished: {},
  GuardEnded: {},
  Ticked: { now: Schema.Number },
});

const SAID = {
  cancel: { busy: "canceling", done: "canceled", failed: "cancelFailed" },
  download: {
    busy: "preparingDownload",
    done: "downloadReady",
    failed: "downloadFailed",
  },
  start: { busy: "starting", done: "started", failed: "startFailed" },
} as const;

class RunExport extends Command.Service<RunExport>()("settings/RunExport", {
  args: { action: Action, exportId: Schema.String },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const words = yield* currentTranslations;
      const start = yield* writer(v1Mutation("startExport"));
      const cancel = yield* writer(v1Mutation("cancelExport"));
      const downloadUrl = yield* writer(
        v1Mutation("getExportDownloadUrl", { invalidates: "none" })
      );
      const actions = {
        cancel: (exportId: string) => cancel({ params: { exportId } }),
        download: (exportId: string) =>
          downloadUrl({ params: { exportId } }).pipe(
            Effect.flatMap(({ url }) =>
              url
                ? Effect.sync(() => {
                    captureEvent("export_completed");
                    downloadFile(url);
                  })
                : Effect.fail(new ExportUnavailable())
            )
          ),
        // A spent weekly quota (429) or a running export (409) fails.
        start: () =>
          Effect.sync(() => captureEvent("export_started")).pipe(
            Effect.andThen(start({})),
            Effect.tapError((error) =>
              Effect.sync(() => {
                captureEvent("export_failed", {
                  error_class: normalizeErrorClass(error),
                });
                captureClientException(error, { operation: "export.start" });
              })
            )
          ),
      } satisfies Record<
        Action,
        (exportId: string) => Effect.Effect<unknown, unknown>
      >;
      return ({ action, exportId }) =>
        Effect.suspend(() => {
          const t = words().t("settings.export");
          const said = SAID[action];
          const id = toast.loading(t(said.busy));
          return actions[action](exportId).pipe(
            Effect.match({
              onFailure: () => toast.error(t(said.failed), { id }),
              onSuccess: () => toast.success(t(said.done), { id }),
            })
          );
        }).pipe(
          // Leaving the page mustn't leave its notification loading.
          detached,
          Effect.as(Message.Finished())
        );
    })
  );
}

class GuardCancel extends Command.Service<GuardCancel>()(
  "settings/GuardCancel",
  { success: Message }
) {
  static readonly layer = this.toLayer(() =>
    Effect.as(Effect.sleep(CANCEL_AFTER_START_GUARD_MS), Message.GuardEnded())
  );
}

const modeOf = (latest: V1Result<"getLatestExport"> | undefined) => {
  if (!latest) {
    return "loading";
  }
  const { canStartNew, job } = latest;
  if (job?.status === "pending" || job?.status === "running") {
    return "cancel";
  }
  if (job?.downloadUrl) {
    return "download";
  }
  return canStartNew ? "start" : "blocked";
};
type Mode = ReturnType<typeof modeOf>;

const VARIANTS = {
  blocked: "secondary",
  cancel: "outline",
  download: "default",
  start: "outline",
} as const;

const activeText = (
  { processedCount, stage }: ExportJob,
  { t: translations }: Translations
) => {
  const t = translations("settings.export");
  if (stage === "snapshotting" && typeof processedCount === "number") {
    return {
      title: t("snapshotting"),
      description: t("snapshotProgress", { count: processedCount }),
    };
  }
  return stage === "archiving"
    ? { title: t("archiving"), description: t("zipping") }
    : { title: t("preparing"), description: t("runsInBackground") };
};

function readyDetails<M>(
  h: Html.H<M>,
  job: ExportJob,
  date: ((at: number) => string) | null,
  { intl, t: translations }: Translations
) {
  const t = translations("settings.export");
  return h.span
    .class(
      "flex flex-wrap gap-x-2 [&>span+span]:before:mr-2 [&>span+span]:before:content-['·']"
    )
    .children(
      h.span.children(t("cardCount", { count: job.cardCount ?? 0 })),
      typeof job.sizeBytes === "number" &&
        h.span.children(formatBytes(job.sizeBytes, intl)),
      job.filesOmitted
        ? h.span
            .attr("title", t("filesOmittedTitle"))
            .children(t("filesUnavailable", { count: job.filesOmitted }))
        : null,
      job.expiresAt && date
        ? h.span.children(t("availableUntil", { date: date(job.expiresAt) }))
        : null
    );
}

const idleCaption = (mode: Mode, job: ExportJob | null) => {
  if (job?.status === "failed") {
    return "lastFailed";
  }
  return mode === "blocked" ? "quotaUsed" : "quotaCaption";
};

/** Starts, follows, cancels and downloads the weekly export. */
export const ExportSection = Html.component({
  name: "ExportSection",
  model: Schema.Struct({
    busy: Schema.Boolean,
    guarded: Schema.Boolean,
    /** Null until the page is live, so dates are in the browser's zone. */
    now: Schema.NullOr(Schema.Number),
  }),
  message: Message,
  reads: { i18n: I18n, latest: LatestExport },
})
  .make({
    init: () => ({ busy: false, guarded: false, now: null }),
    update: {
      Clicked: ($, { action }) => {
        const latest = dataOf($.reads.latest);
        if (
          $.model.busy ||
          action !== modeOf(latest) ||
          (action === "cancel" && $.model.guarded)
        ) {
          return $.model;
        }
        const run = RunExport.make({
          action,
          exportId: latest?.job?.id ?? "",
        });
        return action === "start"
          ? $.evolve({ busy: true, guarded: true })
              .run(run)
              .run(GuardCancel.make())
          : $.evolve({ busy: true }).run(run);
      },
      Finished: ($) => $.evolve({ busy: false }),
      GuardEnded: ($) => $.evolve({ guarded: false }),
      Ticked: ($, { now }) => $.evolve({ now }),
    },
    view: (h, { busy, now }) => {
      const { i18n } = h.reads;
      const t = i18n.t("settings.export");
      const loading = i18n.t("ui")("loading");
      const latest = dataOf(h.reads.latest);
      const mode = modeOf(latest);
      const job = latest?.job ?? null;
      const resetAt = latest?.nextAvailableAt ?? 0;
      const format = new Intl.DateTimeFormat(i18n.intl, {
        dateStyle: "medium",
        timeStyle: "short",
      });
      const date = now === null ? null : (at: number) => format.format(at);
      const available = date && t("nextAvailable", { date: date(resetAt) });
      const ready = mode === "download" ? job : null;
      const labels = {
        blocked: t("availableIn", {
          countdown:
            now === null
              ? "…"
              : formatCountdown(
                  Math.max(0, resetAt - now),
                  i18n.t("settings.format")
                ),
        }),
        cancel: t("cancelExport"),
        download: t("downloadArchive"),
        start: t("startExport"),
      };
      const action = () => {
        if (mode === "loading") {
          return spinner(h, loading);
        }
        const button = h.button
          .attrs({ type: "button", "data-slot": "button" })
          .disabled(busy || mode === "blocked")
          .class(buttonVariants({ size: "sm", variant: VARIANTS[mode] }));
        if (mode === "blocked") {
          return (
            available ? button.attr("title", available) : button
          ).children(labels.blocked);
        }
        return button
          .on("click", Message.Clicked({ action: mode }))
          .children(busy ? spinner(h, loading) : labels[mode]);
      };
      const active = mode === "cancel" && job ? activeText(job, i18n) : null;
      const describe = () => {
        if (mode === "loading") {
          return null;
        }
        return ready
          ? readyDetails(h, ready, date, i18n)
          : (active?.description ?? t(idleCaption(mode, job)));
      };
      const note = latest?.canStartNew ? t("quotaCaption") : available;
      return settingsList(
        h,
        { id: "export", title: i18n.t("settings.data")("exportTitle") },
        h.div.attr("aria-live", "polite").children(
          dataRow(h, {
            icon: h.span
              .class(
                "flex size-7 shrink-0 items-center justify-center rounded-lg",
                ready && "bg-emerald-500 text-white",
                !(ready || active) && "bg-muted text-muted-foreground"
              )
              .children(
                active
                  ? spinner(h, loading)
                  : Icon(h, ready ? CircleCheck : Archive, { class: "size-4" })
              ),
            label: active?.title ?? t(ready ? "ready" : "title"),
            description: describe(),
            action: action(),
          }),
          ready &&
            note &&
            h.p
              .class(
                "text-muted-foreground border-t px-4 py-2.5 text-[13px] leading-5"
              )
              .children(note)
        )
      );
    },
    subscriptions: () => [clock((now) => Message.Ticked({ now }), 30_000)],
  })
  .pipe(Component.provide(Layer.mergeAll(RunExport.layer, GuardCancel.layer)));
