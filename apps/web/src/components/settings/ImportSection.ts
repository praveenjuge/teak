import type { englishMessages, TeakTranslator } from "@teak/shared/i18n";
import {
  IMPORT_FAILURE,
  IMPORT_MODES,
  IMPORT_PICKER_MODES,
  IMPORT_SOURCES,
  type ImportMode,
  importFileMatches,
  importMaxBytes,
} from "@teak/shared/files/importSources";
import { formatBytes } from "@teak/shared/utils/formatBytes";
import { Layer, Schema } from "effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as UiAtom from "effect/ui/UiAtom";
import * as UiSchema from "effect/ui/UiSchema";
import { dataOf } from "@/lib/appStore/store";
import { queryAtom } from "@/lib/appStore/ui";
import { clock } from "@/lib/clock";
import { I18n, type Translations } from "@/lib/i18n";
import { dataQueries } from "@/lib/queries/data";
import { ShowError } from "@/lib/toastCommand";
import { ImportAction, ImportView, Stage } from "./ImportView";
import { formatRelativeTime } from "./importExportFormat";
import {
  CancelImport,
  type ImportJob,
  importCommands,
  KeepFile,
  latestImportAtom,
  SendFile,
  TakeReport,
  UploadPercent,
} from "./importTransfer";
import "@/lib/settingsEnglish";

type ImportProgress = Pick<
  ImportJob,
  | "createdCount"
  | "failedCount"
  | "mode"
  | "parsedCount"
  | "phase"
  | "processedCount"
  | "skippedCount"
  | "status"
>;

type ImportTranslator = TeakTranslator<"settings.import">;

const PHASE_KEYS: Record<
  string,
  keyof typeof englishMessages.settings.import.phases
> = {
  Uploading: "uploading",
  "Waiting to parse": "waitingToParse",
  "Parsing import file": "parsing",
  "Importing cards": "importing",
  "Waiting for card rate limit": "waitingForRateLimit",
  "Canceling import": "canceling",
  "Import complete": "complete",
  "Import failed": "failed",
  "Import canceled": "canceled",
};

const phaseLabel = (t: ImportTranslator, phase: string) => {
  const key = PHASE_KEYS[phase];
  return key ? t(`phases.${key}`) : phase;
};

const acceptFor = (mode: ImportMode) =>
  IMPORT_SOURCES[mode].extensions.join(",");

const ALL_EXTENSIONS = [
  ...new Set(IMPORT_MODES.flatMap((mode) => IMPORT_SOURCES[mode].extensions)),
].join(",");

function isActive(status: ImportJob["status"] | undefined) {
  return (
    status === "uploading" ||
    status === "queued" ||
    status === "parsing" ||
    status === "importing"
  );
}

function validateFile(
  file: File,
  mode: ImportMode,
  t: ImportTranslator,
  locale?: string
): string | null {
  if (!importFileMatches(mode, file.name)) {
    return t("wrongFile", {
      extensions: IMPORT_SOURCES[mode].extensions.join(t("extensionSeparator")),
      source: t(`sources.${mode}.title`),
    });
  }
  const maxBytes = importMaxBytes(mode, file.name);
  if (file.size > maxBytes) {
    return t("fileTooLarge", {
      size: formatBytes(file.size, locale),
      limit: formatBytes(maxBytes, locale),
    });
  }
  if (file.size === 0) {
    return t("fileEmpty");
  }
  return null;
}

function describeFailure(job: ImportJob, t: ImportTranslator): string | null {
  if (job.status !== "failed") {
    return null;
  }
  const { failureClass, mode } = job;
  if (failureClass === IMPORT_FAILURE.INVALID_SOURCE) {
    if (mode === "archive") {
      return t("failure.invalidArchive");
    }
    if (mode === "links") {
      return t("failure.noLinks");
    }
    return t("failure.invalidSource", {
      article: /^[aeiou]/i.test(IMPORT_SOURCES[mode].name) ? "an" : "a",
      source: t(`sources.${mode}.name`),
    });
  }
  if (failureClass === IMPORT_FAILURE.TOO_MANY_ITEMS) {
    return t("failure.tooManyItems");
  }
  if (failureClass === IMPORT_FAILURE.MISSING_URL_COLUMN) {
    return t("failure.missingUrlColumn");
  }
  if (failureClass && /\s/.test(failureClass)) {
    return failureClass;
  }
  return t("failure.generic");
}

function progressPercent(job: ImportProgress, uploadPercent?: number): number {
  switch (job.status) {
    case "uploading":
      return uploadPercent === undefined ? 6 : 6 + uploadPercent * 0.34;
    case "queued":
      return 42;
    case "parsing":
      return 55;
    case "importing":
      return job.parsedCount > 0
        ? 62 + 36 * Math.min(1, job.processedCount / job.parsedCount)
        : 62;
    case "completed":
      return 100;
    default:
      return 100;
  }
}

const Pending = Schema.Struct({
  mode: Schema.Literals(IMPORT_MODES),
  name: Schema.String,
  size: Schema.Number,
});
type Pending = typeof Pending.Type;

export type ImportState =
  | { kind: "idle" }
  | { kind: "confirming"; pending: Pending; resume: boolean }
  | { kind: "interrupted"; job: ImportJob }
  | { kind: "running"; job: ImportProgress };

const uploadStartingJob = (mode: ImportMode): ImportProgress => ({
  mode,
  status: "uploading",
  phase: "Uploading",
  parsedCount: 0,
  processedCount: 0,
  createdCount: 0,
  skippedCount: 0,
  failedCount: 0,
});

export function importState(
  job: ImportJob | null,
  uploading: boolean,
  pending: Pending | null
): ImportState {
  const interrupted = job?.status === "uploading" && !uploading;
  if (job && isActive(job.status) && !interrupted) {
    return { kind: "running", job };
  }
  if (uploading) {
    return {
      kind: "running",
      job: uploadStartingJob(job?.mode ?? "bookmarks"),
    };
  }
  if (pending) {
    return { kind: "confirming", pending, resume: interrupted };
  }
  if (job && interrupted) {
    return { kind: "interrupted", job };
  }
  return { kind: "idle" };
}

export const LatestImport = UiAtom.share(latestImportAtom, {
  name: "LatestImport",
});

const failuresAtom = Atom.family((importId: string) =>
  queryAtom(dataQueries.importFailures({ importId }))
);
/** What the last import couldn't save, once it has ended. */
const ImportFailures = UiAtom.share(
  Atom.readable((get) => {
    const job = dataOf(get(latestImportAtom));
    return job && !isActive(job.status) && job.failedCount > 0
      ? get(failuresAtom(job.id))
      : AsyncResult.initial<never, unknown>();
  }),
  { name: "ImportFailures" }
);

const Message = UiSchema.TaggedEnum({
  Acted: { action: ImportAction },
  Finished: {},
  Ticked: { now: Schema.Number },
});

const runningStage = (
  job: ImportProgress,
  percent: number | null,
  t: ImportTranslator
) => {
  const uploading = job.status === "uploading";
  const counts = (
    [
      { destructive: false, label: "created", value: job.createdCount },
      { destructive: false, label: "skipped", value: job.skippedCount },
      { destructive: true, label: "failed", value: job.failedCount },
    ] as const
  )
    .filter(({ value }) => value > 0)
    .map(({ destructive, label, value }) => ({
      destructive,
      text: t(label, { count: value }),
    }));
  return Stage.Running({
    phase: phaseLabel(t, job.phase),
    percent: progressPercent(job, percent ?? undefined),
    upload: uploading && percent !== null ? `${percent}%` : null,
    background: uploading ? null : t("continuesInBackground"),
    counts,
  });
};

/** "Last import: …", null with none yet. */
const lastImport = (
  job: ImportJob | null | undefined,
  now: number | null,
  { intl, t: translations }: Translations
) => {
  const t = translations("settings.import");
  if (job === undefined) {
    return t("loadingLast");
  }
  if (job === null) {
    return null;
  }
  const at = job.completedAt ?? job.updatedAt;
  return t("lastImport", {
    created: job.createdCount,
    skipped: job.skippedCount,
    failed: job.failedCount,
    when: formatRelativeTime(
      at,
      now ?? at,
      translations("settings.format"),
      intl
    ),
  });
};

const idleStage = (
  job: ImportJob | null | undefined,
  source: (typeof IMPORT_PICKER_MODES)[number],
  now: number | null,
  i18n: Translations
) => {
  const t = i18n.t("settings.import");
  return Stage.Idle({
    source: {
      selected: source,
      items: IMPORT_PICKER_MODES.map((value) => ({
        value,
        label: t(`sources.${value}.title`),
      })),
      pending: false,
      saving: "",
      secondary: {},
      languageNames: false,
      placeholder: "",
      uiLocale: i18n.intl ?? "en",
      label: t("importFrom"),
    },
    file: t("file"),
    orDrop: t("orDrop"),
    hint: `${t(`sources.${source}.hint`)} ${t("upTo", { size: formatBytes(IMPORT_SOURCES[source].maxBytes, i18n.intl) })}`,
    example: source === "csv" ? t("csvExample") : null,
    loading: job === undefined,
    lastText: lastImport(job, now, i18n),
    // Holds its place until the browser's clock is known.
    lastHidden: Boolean(job) && now === null,
    lastFile: job?.fileName
      ? t("lastImportFile", {
          file: job.fileName,
          source: t(`sources.${job.mode}.title`),
        })
      : null,
  });
};

const stageOf = (
  state: ImportState,
  {
    job,
    now,
    percent,
    source,
  }: {
    job: ImportJob | null | undefined;
    now: number | null;
    percent: number | null;
    source: (typeof IMPORT_PICKER_MODES)[number];
  },
  i18n: Translations
) => {
  const t = i18n.t("settings.import");
  switch (state.kind) {
    case "confirming": {
      const { mode, name, size } = state.pending;
      return Stage.Confirming({
        name,
        description: `${t(`sources.${mode}.title`)} · ${formatBytes(size, i18n.intl)}`,
        cancel: i18n.t("common")("cancel"),
        confirm: t(state.resume ? "resumeUpload" : "startImport"),
      });
    }
    case "interrupted":
      return Stage.Interrupted({
        title: t("uploadInterrupted"),
        hint: t("resumeHint", {
          source: t(`sources.${state.job.mode}.title`),
        }),
      });
    case "running":
      return runningStage(state.job, percent, t);
    default:
      return idleStage(job, source, now, i18n);
  }
};

const canCancel = (state: ImportState) =>
  state.kind === "running" ||
  state.kind === "interrupted" ||
  (state.kind === "confirming" && state.resume);

/** Picks a file, uploads it, and follows the import it starts. */
export const ImportSection = Html.component({
  name: "ImportSection",
  model: Schema.Struct({
    now: Schema.NullOr(Schema.Number),
    pending: Schema.NullOr(Pending),
    source: Schema.Literals(IMPORT_PICKER_MODES),
  }),
  message: Message,
  reads: {
    failures: ImportFailures,
    i18n: I18n,
    latest: LatestImport,
    percent: UploadPercent,
  },
})
  .make({
    init: () => ({ now: null, pending: null, source: "bookmarks" }),
    update: {
      Ticked: ($, { now }) => $.evolve({ now }),
      Acted: ($, { action }) => {
        const { i18n, percent } = $.reads;
        const job = dataOf($.reads.latest) ?? null;
        const state = importState(job, percent !== null, $.model.pending);
        switch (action._tag) {
          case "Source":
            return $.evolve({ source: action.value });
          case "Selected": {
            if (state.kind !== "idle" && state.kind !== "interrupted") {
              return $.model;
            }
            const { file } = action;
            const mode =
              state.kind === "interrupted" ? state.job.mode : $.model.source;
            const problem = validateFile(
              file,
              mode,
              i18n.t("settings.import"),
              i18n.intl
            );
            return problem
              ? $.run(ShowError.make({ message: problem }))
              : $.evolve({
                  pending: { mode, name: file.name, size: file.size },
                }).run(KeepFile.make({ file }));
          }
          case "Discard":
            return $.evolve({ pending: null }).run(
              KeepFile.make({ file: null })
            );
          case "Confirm":
            return state.kind === "confirming"
              ? $.evolve({ pending: null }).run(
                  SendFile.make({
                    mode: state.pending.mode,
                    resume: state.resume,
                  })
                )
              : $.model;
          case "Cancel":
            return canCancel(state)
              ? $.evolve({ pending: null }).run(
                  CancelImport.make({ importId: job?.id ?? null })
                )
              : $.model;
          case "CopyReport":
          case "DownloadReport":
            return job
              ? $.run(
                  TakeReport.make({
                    importId: job.id,
                    to: action._tag === "CopyReport" ? "clipboard" : "file",
                  })
                )
              : $.model;
          default:
            return $.model;
        }
      },
      Finished: ($) => $.model,
    },
    view: (h, { now, pending, source }) => {
      const { failures, i18n, latest, percent } = h.reads;
      const t = i18n.t("settings.import");
      const job = dataOf(latest);
      const state = importState(job ?? null, percent !== null, pending);
      const running = state.kind === "running";
      const interrupted = state.kind === "interrupted";
      const ended = !running && job && !isActive(job.status) ? job : null;
      return ImportView(h, {
        props: {
          title: i18n.t("settings.data")("importTitle"),
          loading: i18n.t("ui")("loading"),
          stage: stageOf(state, { job, now, percent, source }, i18n),
          accept: interrupted ? ALL_EXTENSIONS : acceptFor(source),
          fileLabel: interrupted
            ? t("chooseResumeFile")
            : t("chooseFileFrom", { source: t(`sources.${source}.title`) }),
          choose: t(interrupted ? "resumeUpload" : "chooseFile"),
          cancel: canCancel(state) ? t("cancelImport") : null,
          failure: ended && describeFailure(ended, t),
          stopped: t("importStopped"),
          failedItems: t("failedItems"),
          samples: ended ? (dataOf(failures) ?? []) : [],
          report: !running && Boolean(job?.reportAvailable),
          copy: t("copyReport"),
          download: t("downloadReport"),
        },
        onEmit: (action) => Message.Acted({ action }),
      });
    },
    subscriptions: () => [clock((now) => Message.Ticked({ now }), 60_000)],
  })
  .pipe(Component.provide(Layer.mergeAll(importCommands, ShowError.layer)));
