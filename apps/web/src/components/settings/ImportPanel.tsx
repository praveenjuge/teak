import type { V1Result } from "@teak/api/operations";
import type { englishMessages, TeakTranslator } from "@teak/i18n";
import { useIntlLocale, useTranslations } from "@teak/i18n/react";
import { captureEvent, resolveSizeBucket } from "@teak/shared/analytics";
import { captureClientException } from "@teak/shared/clientTelemetry";
import {
  IMPORT_FAILURE,
  IMPORT_MODES,
  IMPORT_PICKER_MODES,
  IMPORT_SOURCES,
  type ImportMode,
  importFileMatches,
  importMaxBytes,
} from "@teak/shared/importSources";
import { normalizeErrorClass } from "@teak/shared/telemetry";
import { formatBytes } from "@teak/shared/utils/formatBytes";
import { Effect, Fiber } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { useRef, useState } from "react";
import { toast } from "@/components/ui/toast";
import { v1Mutation } from "@/lib/appQueries";
import { skipToken, useMutation, useQuery } from "@/lib/appStore";
import { writeClipboardText } from "@/lib/clipboard";
import { dataQueries } from "@/lib/queries/data";
import { fire, useScoped } from "@/lib/scoped";
import { isAbortError } from "@/lib/upload/pipeline";
import { useHydratedNow } from "../../hooks/useHydratedNow";
import { useServerErrors } from "../../hooks/useServerErrors";
import { EffectView } from "../ui/EffectView";
import { type ImportAction, ImportView, Stage } from "./ImportView";

import {
  type FormatTranslator,
  formatRelativeTime,
} from "./importExportFormat";
import { sendImportParts } from "./importUpload";

type ImportJob = NonNullable<V1Result<"getLatestImport">["import"]>;

const createImport = v1Mutation("createImport");
const resumeImport = v1Mutation("resumeImport");
const completeImport = v1Mutation("completeImport");
const recordImportPart = v1Mutation("recordImportPart");
const cancelImportJob = v1Mutation("cancelImport");
const getImportReportUrl = v1Mutation("getImportReportUrl", {
  invalidates: "none",
});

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

interface ImportPanelProps {
  onActiveChange?: (active: boolean) => void;
}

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

function describeImport(
  job: ImportJob,
  now: number,
  t: ImportTranslator,
  tFormat: FormatTranslator,
  locale: string | undefined
): string {
  return t("lastImport", {
    created: job.createdCount,
    skipped: job.skippedCount,
    failed: job.failedCount,
    when: formatRelativeTime(
      job.completedAt ?? job.updatedAt,
      now,
      tFormat,
      locale
    ),
  });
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

interface PendingImport {
  file: File;
  mode: ImportMode;
}

export type ImportPanelState =
  | { kind: "idle" }
  | { kind: "confirming"; pending: PendingImport; resume: boolean }
  | { kind: "interrupted"; job: ImportJob }
  | { kind: "running"; job: ImportProgress };

function uploadStartingJob(mode: ImportMode): ImportProgress {
  return {
    mode,
    status: "uploading",
    phase: "Uploading",
    parsedCount: 0,
    processedCount: 0,
    createdCount: 0,
    skippedCount: 0,
    failedCount: 0,
  };
}

export function importPanelState(
  job: ImportJob | null,
  transporting: boolean,
  pending: PendingImport | null
): ImportPanelState {
  const uploadInterrupted = job?.status === "uploading" && !transporting;
  if (job && isActive(job.status) && !uploadInterrupted) {
    return { kind: "running", job };
  }
  if (transporting) {
    return {
      kind: "running",
      job: uploadStartingJob(job?.mode ?? "bookmarks"),
    };
  }
  if (pending) {
    return { kind: "confirming", pending, resume: uploadInterrupted };
  }
  if (job && uploadInterrupted) {
    return { kind: "interrupted", job };
  }
  return { kind: "idle" };
}

export function ImportPanel({ onActiveChange }: ImportPanelProps) {
  const t = useTranslations("settings.import");
  const tData = useTranslations("settings.data");
  const tc = useTranslations("common");
  const tFormat = useTranslations("settings.format");
  const locale = useIntlLocale();
  const now = useHydratedNow();
  const serverErrors = useServerErrors();
  const errorMessage = (error: unknown, fallback = t("startFailed")) =>
    serverErrors.message(
      error,
      error instanceof Error ? error.message : fallback
    );
  const createUpload = useMutation(createImport).run;
  const resumeUpload = useMutation(resumeImport).run;
  const completeUpload = useMutation(completeImport).run;
  const recordPart = useMutation(recordImportPart).run;
  const cancelImport = useMutation(cancelImportJob).run;
  const getReportUrl = useMutation(getImportReportUrl).run;
  const latest = useQuery(dataQueries.latestImport()).data;
  const [source, setSource] = useState<ImportMode>("bookmarks");
  const uploadRef = useRef<Fiber.Fiber<void> | null>(null);
  const observedImportIdRef = useRef<string | null>(null);
  const [uploadPercent, setUploadPercent] = useState<number>();
  const [transporting, setTransporting] = useState(false);
  const [pending, setPending] = useState<PendingImport | null>(null);

  const job = latest ?? null;
  const state = importPanelState(job, transporting, pending);
  const running = state.kind === "running";
  const finishedJob = !running && job && !isActive(job.status) ? job : null;
  const terminalFailure = finishedJob ? describeFailure(finishedJob, t) : null;

  const failureSamples = useQuery(
    dataQueries.importFailures(
      job && !isActive(job.status) && job.failedCount > 0
        ? { importId: job.id }
        : skipToken
    )
  ).data;

  useScoped(
    () =>
      Effect.sync(() => {
        if (!(latest && latest.id === observedImportIdRef.current)) {
          return;
        }
        if (latest.status === "completed") {
          captureEvent("import_completed");
        } else if (latest.status === "failed") {
          captureEvent("import_failed", {});
        } else if (latest.status !== "canceled") {
          return;
        }
        observedImportIdRef.current = null;
      }),
    [latest]
  );

  const performUpload = (file: File, mode: ImportMode) =>
    Effect.gen(function* () {
      captureEvent("import_started");
      setTransporting(true);
      setUploadPercent(0);
      onActiveChange?.(true);
      const fileFields = {
        fileName: file.name,
        fileSize: file.size,
        fileLastModified: file.lastModified,
      };
      const plan = yield* job?.status === "uploading"
        ? resumeUpload({ body: fileFields })
        : createUpload({ body: { mode, ...fileFields } });
      observedImportIdRef.current = plan.id;
      yield* sendImportParts(file, plan, setUploadPercent, (part) =>
        recordPart({ params: { importId: plan.id }, body: part })
      );
      yield* completeUpload({ params: { importId: plan.id } });
      captureEvent("file_upload_completed", {
        bucket: "import",
        size_bucket: resolveSizeBucket(file.size),
      });
    }).pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          if (!isAbortError(error)) {
            const errorClass = normalizeErrorClass(error);
            captureEvent("file_upload_failed", {
              bucket: "import",
              error_class: errorClass,
              size_bucket: resolveSizeBucket(file.size),
            });
            captureEvent("import_failed", { error_class: errorClass });
            captureClientException(error, { mode, operation: "import.upload" });
            toast.error(errorMessage(error));
          }
          observedImportIdRef.current = null;
        })
      ),
      Effect.onInterrupt(() =>
        Effect.sync(() => {
          observedImportIdRef.current = null;
        })
      ),
      Effect.ensuring(
        Effect.sync(() => {
          setTransporting(false);
          onActiveChange?.(false);
        })
      )
    );

  const stageFile = (file: File, mode: ImportMode) => {
    const error = validateFile(file, mode, t, locale);
    if (error) {
      toast.error(error);
      return;
    }
    setPending({ file, mode });
  };

  const confirmPending = () => {
    if (!pending) {
      return;
    }
    const { file, mode } = pending;
    setPending(null);
    uploadRef.current = Effect.runFork(performUpload(file, mode));
  };

  const cancel = () => {
    const upload = uploadRef.current;
    uploadRef.current = null;
    fire(
      Effect.gen(function* () {
        if (upload) {
          yield* Fiber.interrupt(upload);
        }
        if (job) {
          yield* cancelImport({ params: { importId: job.id } });
        }
      }).pipe(
        Effect.catch((error) =>
          Effect.sync(() => toast.error(errorMessage(error, t("cancelFailed"))))
        ),
        Effect.ensuring(
          Effect.sync(() => {
            setTransporting(false);
            onActiveChange?.(false);
          })
        )
      )
    );
  };

  const reportText = (importId: string) =>
    getReportUrl({ params: { importId } }).pipe(
      Effect.flatMap(({ url }) => HttpClient.get(url)),
      Effect.flatMap((response) =>
        response.status >= 200 && response.status < 300
          ? response.text
          : Effect.fail(new Error(t("reportLoadFailed")))
      ),
      Effect.provide(FetchHttpClient.layer),
      // A plain GET to the files host: no `traceparent` to preflight.
      Effect.provideService(HttpClient.TracerPropagationEnabled, false)
    );

  const copyReport = () => {
    if (!job) {
      return;
    }
    fire(
      reportText(job.id).pipe(
        Effect.flatMap((text) => writeClipboardText(text)),
        Effect.match({
          onFailure: (error) =>
            toast.error(errorMessage(error, t("reportCopyFailed"))),
          onSuccess: () => toast.success(t("reportCopied")),
        })
      )
    );
  };

  const downloadReport = () => {
    if (!job) {
      return;
    }
    fire(
      getReportUrl({ params: { importId: job.id } }).pipe(
        Effect.match({
          onFailure: (error) =>
            toast.error(errorMessage(error, t("reportDownloadFailed"))),
          onSuccess: ({ url }) => {
            const anchor = document.createElement("a");
            anchor.href = url;
            anchor.download = "teak-import-report.txt";
            anchor.click();
          },
        })
      )
    );
  };

  const lastLoading = latest === undefined;
  let lastText = "";
  if (lastLoading) {
    lastText = t("loadingLast");
  } else if (latest && now !== null) {
    lastText = describeImport(latest, now, t, tFormat, locale);
  }

  function stageProps(percent?: number) {
    switch (state.kind) {
      case "confirming": {
        const { file, mode } = state.pending;
        return Stage.Confirming({
          name: file.name,
          description: `${t(`sources.${mode}.title`)} · ${formatBytes(file.size, locale)}`,
          cancel: tc("cancel"),
          confirm: state.resume ? t("resumeUpload") : t("startImport"),
        });
      }
      case "interrupted":
        return Stage.Interrupted({
          title: t("uploadInterrupted"),
          hint: t("resumeHint", {
            source: t(`sources.${state.job.mode}.title`),
          }),
        });
      case "running": {
        const current = state.job;
        const uploading = current.status === "uploading";
        const counts = (
          [
            {
              destructive: false,
              label: "created",
              value: current.createdCount,
            },
            {
              destructive: false,
              label: "skipped",
              value: current.skippedCount,
            },
            { destructive: true, label: "failed", value: current.failedCount },
          ] as const
        )
          .filter(({ value }) => value > 0)
          .map(({ destructive, label, value }) => ({
            destructive,
            text: t(label, { count: value }),
          }));
        return Stage.Running({
          phase: phaseLabel(t, current.phase),
          percent: progressPercent(current, percent),
          upload: uploading && percent !== undefined ? `${percent}%` : null,
          background: uploading ? null : t("continuesInBackground"),
          counts,
        });
      }
      default:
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
            uiLocale: locale ?? "en",
            label: t("importFrom"),
          },
          file: t("file"),
          orDrop: t("orDrop"),
          hint: `${t(`sources.${source}.hint`)} ${t("upTo", { size: formatBytes(IMPORT_SOURCES[source].maxBytes, locale) })}`,
          example: source === "csv" ? t("csvExample") : null,
          loading: lastLoading,
          lastText: latest === null ? null : lastText,
          lastFile: latest?.fileName
            ? t("lastImportFile", {
                file: latest.fileName,
                source: t(`sources.${latest.mode}.title`),
              })
            : null,
        });
    }
  }
  const interrupted = state.kind === "interrupted";
  const canCancel =
    running || interrupted || (state.kind === "confirming" && state.resume);
  function handleAction(action: typeof ImportAction.Type) {
    switch (action._tag) {
      case "Source":
        setSource(action.value);
        break;
      case "Selected":
        if (state.kind === "idle") {
          stageFile(action.file, source);
        } else if (state.kind === "interrupted") {
          stageFile(action.file, state.job.mode);
        }
        break;
      case "Discard":
        setPending(null);
        break;
      case "Confirm":
        if (state.kind === "confirming") {
          confirmPending();
        }
        break;
      case "Cancel":
        if (canCancel) {
          cancel();
        }
        break;
      case "CopyReport":
        copyReport();
        break;
      case "DownloadReport":
        downloadReport();
        break;
      default:
        break;
    }
  }
  const ui = useTranslations("ui");
  return (
    <EffectView
      component={ImportView}
      onEmit={handleAction}
      props={{
        title: tData("importTitle"),
        loading: ui("loading"),
        stage: stageProps(uploadPercent),
        accept: interrupted ? ALL_EXTENSIONS : acceptFor(source),
        fileLabel: interrupted
          ? t("chooseResumeFile")
          : t("chooseFileFrom", { source: t(`sources.${source}.title`) }),
        choose: interrupted ? t("resumeUpload") : t("chooseFile"),
        cancel: canCancel ? t("cancelImport") : null,
        failure: terminalFailure,
        stopped: t("importStopped"),
        failedItems: t("failedItems"),
        samples: finishedJob ? (failureSamples ?? []) : [],
        report: !running && Boolean(job?.reportAvailable),
        copy: t("copyReport"),
        download: t("downloadReport"),
      }}
    />
  );
}
