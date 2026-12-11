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
import { type ChangeEvent, type DragEvent, useRef, useState } from "react";
import {
  ChevronRight,
  Copy,
  Download,
  FileText,
  Upload,
  X,
} from "vadivam-react";
import { toast } from "@/components/ui/toast";
import { v1Mutation } from "@/lib/appQueries";
import { skipToken, useMutation, useQuery } from "@/lib/appStore";
import { writeClipboardText } from "@/lib/clipboard";
import { dataQueries } from "@/lib/queries/data";
import { fire, useScoped } from "@/lib/scoped";
import { isAbortError } from "@/lib/upload/pipeline";
import { useHydratedNow } from "../../hooks/useHydratedNow";
import { useServerErrors } from "../../hooks/useServerErrors";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "../ui/collapsible";
import { Label } from "../ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../ui/select";
import { Spinner } from "../ui/spinner";
import {
  type FormatTranslator,
  formatRelativeTime,
} from "./importExportFormat";
import { sendImportParts } from "./importUpload";
import { SettingsRow, SettingsSection, SettingsTile } from "./SettingsSection";

type ImportJob = NonNullable<V1Result<"getLatestImport">["import"]>;

const createImport = v1Mutation("createImport");
const resumeImport = v1Mutation("resumeImport");
const completeImport = v1Mutation("completeImport");
const recordImportPart = v1Mutation("recordImportPart");
const cancelImportJob = v1Mutation("cancelImport");
const getImportReportUrl = v1Mutation("getImportReportUrl", {
  invalidates: "none",
});

/** What the progress shows, all an upload has before its job exists. */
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

// The server writes each phase in English; these are the ones it writes.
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

// Column names and sample values people copy into a spreadsheet; they stay
// English like the header names Teak reads.
const CSV_EXAMPLE = [
  "url,title,tags,folder,note,created",
  'https://example.com,Example,"design, type",Work/Design,A note,2024-05-01',
].join("\n");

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

export function ImportProgressSummary({
  job,
  uploadPercent,
}: {
  job: ImportProgress | null;
  uploadPercent?: number;
}) {
  const t = useTranslations("settings.import");
  if (!job) {
    return null;
  }
  const active = isActive(job.status);
  const showBar = job.status !== "failed" && job.status !== "canceled";
  const counts = (
    [
      { destructive: false, label: "created", value: job.createdCount },
      { destructive: false, label: "skipped", value: job.skippedCount },
      { destructive: true, label: "failed", value: job.failedCount },
    ] as const
  ).filter((count) => count.value > 0);

  return (
    <div
      aria-live="polite"
      className="min-w-0 space-y-2.5 rounded-xl border p-4"
    >
      <div className="flex items-center gap-2">
        {active ? <Spinner className="size-4" /> : null}
        <span className="font-medium">{phaseLabel(t, job.phase)}</span>
        {job.status === "uploading" && uploadPercent !== undefined ? (
          <span className="text-muted-foreground ml-auto">
            {uploadPercent}%
          </span>
        ) : null}
      </div>
      {showBar ? (
        <div className="bg-muted h-1 overflow-hidden rounded-full">
          <div
            className="bg-primary h-full rounded-full transition-[width] duration-500"
            style={{ width: `${progressPercent(job, uploadPercent)}%` }}
          />
        </div>
      ) : null}
      {counts.length > 0 ? (
        <div className="text-muted-foreground flex flex-wrap gap-x-3">
          {counts.map((count) => (
            <span
              className={count.destructive ? "text-destructive" : undefined}
              key={count.label}
            >
              {t(count.label, { count: count.value })}
            </span>
          ))}
        </div>
      ) : null}
      {active && job.status !== "uploading" ? (
        <p className="text-muted-foreground">{t("continuesInBackground")}</p>
      ) : null}
    </div>
  );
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

export function ImportSourceHint({ mode }: { mode: ImportMode }) {
  const t = useTranslations("settings.import");
  const locale = useIntlLocale();
  return (
    <>
      <p className="text-muted-foreground text-xs leading-5">
        {t(`sources.${mode}.hint`)}{" "}
        {t("upTo", {
          size: formatBytes(IMPORT_SOURCES[mode].maxBytes, locale),
        })}
      </p>
      {mode === "csv" ? (
        <Collapsible>
          <CollapsibleTrigger className="group text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 inline-flex items-center gap-1 rounded-sm text-xs leading-5 outline-none focus-visible:ring-[3px]">
            <ChevronRight className="size-3.5 transition-transform duration-200 ease-out group-data-panel-open:rotate-90" />
            {t("csvExample")}
          </CollapsibleTrigger>
          <CollapsibleContent>
            <pre className="bg-muted mt-1.5 overflow-x-auto rounded-lg px-3 py-2 font-mono text-xs leading-5">
              {CSV_EXAMPLE}
            </pre>
          </CollapsibleContent>
        </Collapsible>
      ) : null}
    </>
  );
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
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const resumeInput = useRef<HTMLInputElement>(null);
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
      // Cancelled: the import is called off on the server too (`cancel`).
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

  const handleInputChange = (
    event: ChangeEvent<HTMLInputElement>,
    mode: ImportMode
  ) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) {
      stageFile(file, mode);
    }
  };

  const handleResumeInput = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file && job) {
      stageFile(file, job.mode);
    }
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

  /** The report's text, read from where the server signed it. */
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

  const dropFile = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer.files?.[0];
    if (file) {
      stageFile(file, source);
    }
  };

  return (
    <SettingsSection id="import" layout="list" title={tData("importTitle")}>
      {state.kind === "confirming" ? (
        <SettingsRow
          action={
            <>
              <Button
                onClick={() => setPending(null)}
                size="sm"
                variant="outline"
              >
                {tc("cancel")}
              </Button>
              <Button onClick={confirmPending} size="sm">
                {state.resume ? t("resumeUpload") : t("startImport")}
              </Button>
            </>
          }
          description={`${t(`sources.${state.pending.mode}.title`)} · ${formatBytes(state.pending.file.size, locale)}`}
          icon={<SettingsTile icon={FileText} />}
          label={
            <span className="block truncate">{state.pending.file.name}</span>
          }
        />
      ) : null}

      {state.kind === "idle" ? (
        // biome-ignore lint/a11y/noStaticElementInteractions: dropping a file is a shortcut; "Choose file" does the same with the keyboard.
        // biome-ignore lint/a11y/noNoninteractiveElementInteractions: as above
        <div
          className={cn(
            "divide-y transition-colors",
            dragging && "bg-primary/5"
          )}
          data-no-drop=""
          onDragLeave={() => setDragging(false)}
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDrop={dropFile}
        >
          <SettingsRow
            action={
              <Select
                // Lets the trigger show the chosen source's name, not its id.
                items={IMPORT_PICKER_MODES.map((mode) => ({
                  label: t(`sources.${mode}.title`),
                  value: mode,
                }))}
                onValueChange={(value) => {
                  if (value) {
                    setSource(value as ImportMode);
                  }
                }}
                value={source}
              >
                <SelectTrigger
                  className="min-w-44"
                  id="import-source"
                  size="sm"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent align="end">
                  {IMPORT_PICKER_MODES.map((mode) => (
                    <SelectItem key={mode} value={mode}>
                      {t(`sources.${mode}.title`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            }
            label={
              <Label className="font-normal" htmlFor="import-source">
                {t("importFrom")}
              </Label>
            }
          />
          <SettingsRow
            action={
              <>
                <span className="text-muted-foreground text-xs max-sm:hidden pointer-coarse:hidden">
                  {t("orDrop")}
                </span>
                <Button
                  onClick={() => fileInput.current?.click()}
                  size="sm"
                  variant="outline"
                >
                  <Upload />
                  {t("chooseFile")}
                </Button>
              </>
            }
            description={<ImportSourceHint mode={source} />}
            label={t("file")}
          />
          {latest === null ? null : (
            <div className="text-muted-foreground flex min-w-0 items-center gap-2 px-4 py-2.5 text-xs leading-5">
              {lastLoading ? <Spinner className="size-4" /> : null}
              <span className="min-w-0 break-words">
                {lastText}
                {latest?.fileName ? (
                  <span className="block break-words">
                    {t("lastImportFile", {
                      file: latest.fileName,
                      source: t(`sources.${latest.mode}.title`),
                    })}
                  </span>
                ) : null}
              </span>
            </div>
          )}
        </div>
      ) : null}

      {state.kind === "interrupted" ? (
        <SettingsRow
          action={
            <Button
              onClick={() => resumeInput.current?.click()}
              size="sm"
              variant="outline"
            >
              <Upload />
              {t("resumeUpload")}
            </Button>
          }
          description={t("resumeHint", {
            source: t(`sources.${state.job.mode}.title`),
          })}
          label={t("uploadInterrupted")}
        />
      ) : null}

      <input
        accept={acceptFor(source)}
        aria-label={t("chooseFileFrom", {
          source: t(`sources.${source}.title`),
        })}
        className="hidden"
        onChange={(event) => handleInputChange(event, source)}
        ref={fileInput}
        type="file"
      />
      <input
        accept={ALL_EXTENSIONS}
        aria-label={t("chooseResumeFile")}
        className="hidden"
        onChange={handleResumeInput}
        ref={resumeInput}
        type="file"
      />

      {state.kind === "running" ? (
        <div className="min-w-0 px-4 py-3 text-sm">
          <ImportProgressSummary
            job={state.job}
            uploadPercent={uploadPercent}
          />
        </div>
      ) : null}

      {running ||
      state.kind === "interrupted" ||
      (state.kind === "confirming" && state.resume) ? (
        <div className="flex justify-end px-4 py-2.5">
          <Button onClick={() => void cancel()} size="sm" variant="ghost">
            {t("cancelImport")}
          </Button>
        </div>
      ) : null}

      {terminalFailure ? (
        <div className="bg-destructive/2 text-destructive min-w-0 px-4 py-3 text-sm">
          <div className="font-medium">{t("importStopped")}</div>
          <p className="mt-1 break-words">{terminalFailure}</p>
        </div>
      ) : null}

      {finishedJob && failureSamples && failureSamples.length > 0 ? (
        <div className="min-w-0 space-y-1.5 px-4 py-3 text-sm">
          <div className="font-medium">{t("failedItems")}</div>
          <ul className="max-h-40 space-y-1.5 overflow-y-auto pr-1">
            {failureSamples.map((sample) => (
              <li
                className="flex min-w-0 items-start gap-2"
                key={`${sample.sourceIndex}-${sample.item}`}
              >
                <X className="text-destructive mt-0.5 size-3.5 shrink-0" />
                <span className="min-w-0">
                  {/* Older imports wrote reasons like "Row 4 has no url"
                  under the label "Row 4". */}
                  {sample.reason.startsWith(`${sample.item} `) ? null : (
                    <span className="block break-words">{sample.item}</span>
                  )}
                  <span className="text-muted-foreground block break-words">
                    {sample.reason}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {!running && job?.reportAvailable ? (
        <div className="flex min-w-0 flex-wrap justify-end gap-2 px-4 py-2.5">
          <Button
            className="min-w-0"
            onClick={() => void copyReport()}
            size="sm"
            variant="outline"
          >
            <Copy />
            {t("copyReport")}
          </Button>
          <Button
            className="min-w-0"
            onClick={() => void downloadReport()}
            size="sm"
            variant="outline"
          >
            <Download />
            {t("downloadReport")}
          </Button>
        </div>
      ) : null}
    </SettingsSection>
  );
}
