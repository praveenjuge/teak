import type { Id } from "@teak/api/appApi/model";
import { CARD_ERROR_MESSAGES } from "@teak/shared/constants";
import {
  IMPORT_CARD_BATCH,
  IMPORT_INDEX_BATCH,
  type ImportMode,
} from "@teak/shared/import/constants";
import {
  type ImportIndexItem,
  importFileKey,
  importReportKey,
  importStagedPartKey,
  importStagedPartKeys,
  importStoredContentType,
  normalizeIndexItem,
} from "@teak/shared/import/indexItems";
import { assertImportCardCount } from "@teak/shared/import/validate";
import { isMarkdownFileName } from "@teak/shared/markdown";
import { urlKey } from "@teak/shared/utils/urlKey";
import { Effect, Result } from "effect";
import { failureOf } from "../../boundary/entry";
import { errorMessage } from "../../errors";
import { InvalidOpInput } from "../../opFailure";
import type { FilesOp } from "../../ops";
import type { ImportParams } from "../../protocol";
import { queueObjectDeletions } from "../../queues/objectDeletions";
import { runCrypto, sha256Hex } from "../../services/crypto";
import { reportBackgroundError } from "../../telemetry";
import { isBackendUnavailable } from "../backend";
import { backendCall, type OpDeps, resolveOpDeps, withinBudget } from "../deps";
import { type FilesOpCall, isRetryableFilesError } from "../filesOps";
import {
  BACKEND_STEP,
  exponentialStep,
  runReported,
  type StepContext,
  stepAttempts,
  type WorkflowRun,
} from "../runtime";
import {
  call,
  causeOf,
  effectful,
  effectSteps,
  type StepCallFailed,
  StepFailed,
  StepNonRetryable,
  type WorkflowServices,
} from "../step";
import { importIndexFailureClass } from "./source";
import type { getWorkflowJob } from "./vault/jobs";

export type ImportOutcome = "canceled" | "completed" | "failed";

type WorkflowJob = NonNullable<ReturnType<typeof getWorkflowJob>>;
type StagedState = NonNullable<WorkflowJob["stagedItems"]>;

export type StagedItem = Omit<
  Extract<ImportIndexItem, { status: "pending" }>,
  "status"
>;

interface ExtractEntry {
  contentType: string;
  destinationKey: string;
  path: string;
}

type Outcome<T = object> =
  | ({ ok: true } & T)
  | { failureClass: string; ok: false };

type BatchOutcome =
  | { kind: "canceled" }
  | { kind: "done" }
  | { failureClass: string; kind: "failed" }
  | { kind: "more" }
  | { delayMs: number; kind: "sleep" };

const IMPORT_STEP = exponentialStep(6, 10_000);
const FINALIZE_STEP = exponentialStep(3, 500);
const TERMINAL_STATUSES = new Set(["completed", "failed", "canceled"]);
const INSERT_BATCH_BYTES = 2 * 1024 * 1024;
export const STAGED_PART_BYTES = 8 * 1024 * 1024;
const MARKDOWN_READS_AT_ONCE = 8;
const REPORT_PAGE_SIZE = 200;
const encoder = new TextEncoder();

const reportLabel = (text: string) =>
  text.length > 1024 ? `${text.slice(0, 1024)}…` : text;

const failureClassOf = (error: unknown, fallback: string) =>
  error instanceof Error ? error.message.slice(0, 160) : fallback;

export const FILE_EXTRACT_FAILED_REASON =
  "This file couldn't be imported from the archive. Upload it on its own.";

const jsonBytes = (value: unknown) =>
  encoder.encode(JSON.stringify(value)).byteLength;

const chunkByBytes = <T>(
  items: T[],
  maxBytes: number,
  maxItems = Number.POSITIVE_INFINITY
): T[][] => {
  const chunks: T[][] = [];
  let current: T[] = [];
  let bytes = 0;
  for (const item of items) {
    const size = jsonBytes(item);
    if (
      current.length &&
      (bytes + size > maxBytes || current.length >= maxItems)
    ) {
      chunks.push(current);
      current = [];
      bytes = 0;
    }
    current.push(item);
    bytes += size;
  }
  if (current.length) {
    chunks.push(current);
  }
  return chunks;
};

const seenHash = async (key: string) =>
  (await runCrypto(sha256Hex(key))).slice(0, 32);
const linkSeenHash = (url: string) => seenHash(urlKey(url) ?? url);

const withoutStatus = <T extends { status: string }>({
  status: _status,
  ...rest
}: T): Omit<T, "status"> => rest;

export const runImport = (
  run: WorkflowRun<ImportParams>,
  deps: OpDeps = {}
): Effect.Effect<{ status: ImportOutcome }, unknown, WorkflowServices> => {
  const { backend, ops } = resolveOpDeps(run, deps);
  const { env, step } = run;
  const steps = effectSteps(step);
  const jobId = run.params.jobId as Id<"importJobs">;
  const imports = effectful(backend.imports());
  const bucket = () => env.BUCKET;
  const filesOp = <Op extends FilesOp>(spec: FilesOpCall<Op>) =>
    call(() => ops(spec));
  // A failure the run chose: its message is what the step records.
  const failWith = (message: string) =>
    Effect.fail(new StepFailed({ message }));

  const loadJob = () => imports.getImportJob({ jobId });

  // A Files op that says a retry can clear it (an R2 hiccup) retries the
  // step; on its last attempt it fails the page or batch, as any other error.
  let lastAttempt = false;
  const importStep =
    <T, E>(body: () => Effect.Effect<T, E, WorkflowServices>) =>
    (ctx: StepContext) =>
      Effect.suspend(() => {
        lastAttempt = ctx.attempt >= stepAttempts(IMPORT_STEP);
        return body();
      });
  const shouldRetry = (failure: unknown) => {
    const error = causeOf(failure);
    return (
      isBackendUnavailable(error) ||
      (isRetryableFilesError(error) && !lastAttempt)
    );
  };

  const ensureOwned = Effect.fn(function* (userId: string, key: string) {
    if (!(yield* imports.registerObject({ key, userId }))) {
      return yield* failWith("account_storage_write_denied");
    }
  });

  const bindSourceVersion = Effect.fn(function* (job: WorkflowJob) {
    if (job.sourceEtag) {
      return job.sourceEtag;
    }
    const head = yield* filesOp({
      op: "head-object",
      params: { key: job.sourceKey },
    });
    if (head.kind !== "ok" || !head.data.exists || !head.data.etag) {
      return yield* failWith("missing_source");
    }
    if (head.data.size !== job.fileSize) {
      return yield* failWith("source_changed");
    }
    const bound: string = yield* imports.bindImportSource({
      jobId,
      sourceEtag: head.data.etag,
    });
    return bound;
  });

  const readIndexPage = Effect.fn(function* (
    job: WorkflowJob,
    cursor: number,
    sourceEtag: string
  ) {
    const outcome = yield* filesOp({
      declineCodes: ["INVALID_INPUT"],
      op: "index-import-source",
      params: {
        cursor,
        expectedSize: job.fileSize,
        mode: job.mode,
        sourceEtag,
        sourceKey: job.sourceKey,
      },
    });
    if (outcome.kind === "ok") {
      return outcome.data;
    }
    if (outcome.code === "INVALID_INPUT") {
      return yield* failWith(importIndexFailureClass(outcome.message));
    }
    return yield* failWith("import_source_unavailable");
  });

  const readMarkdown = Effect.fn(function* (
    job: WorkflowJob,
    sourceEtag: string,
    path: string
  ) {
    const outcome = yield* filesOp({
      op: "read-import-markdown",
      params: { path, sourceEtag, sourceKey: job.sourceKey },
    });
    if (outcome.kind !== "ok") {
      return yield* failWith("markdown_source_unavailable");
    }
    return outcome.data;
  });

  /**
   * Reads one source page as import items. `seen` holds the URLs of the
   * page's items that were importable before any Markdown was read: a later
   * item with one of them is a duplicate.
   */
  const readPage = Effect.fn(function* (
    job: WorkflowJob,
    sourceEtag: string,
    cursor: number,
    { markdown = true } = {}
  ) {
    const page = yield* readIndexPage(job, cursor, sourceEtag);
    yield* call(() =>
      assertImportCardCount(page.total, job.mode as ImportMode)
    );
    if (page.sourceEtag !== sourceEtag) {
      return yield* failWith("source_changed");
    }
    if (page.nextCursor !== null && page.nextCursor <= cursor) {
      return yield* Effect.fail(new InvalidOpInput("invalid_import_cursor"));
    }
    const seen = new Set<string>();
    const items: ImportIndexItem[] = page.items.map((raw) => {
      if (raw.error) {
        return {
          content: (raw.label ?? `Item ${raw.sourceIndex + 1}`).slice(
            0,
            100_000
          ),
          failureCode:
            job.mode === "archive" ? "INVALID_ITEM" : "INVALID_BOOKMARK",
          failureReason: raw.error,
          sourceIndex: raw.sourceIndex,
          status: "failed" as const,
          type: "text" as const,
        };
      }
      const entries = new Map<string, { uncompressedSize: number }>();
      if (raw.file) {
        entries.set(raw.file.path, raw.file);
      }
      return normalizeIndexItem(raw.card, raw.sourceIndex, entries, seen);
    });
    if (markdown) {
      yield* Effect.forEach(
        items,
        (item) =>
          item.status === "pending" &&
          item.type === "document" &&
          item.filePath &&
          item.fileName &&
          isMarkdownFileName(item.fileName)
            ? readMarkdown(job, sourceEtag, item.filePath).pipe(
                Effect.tap((read) =>
                  Effect.sync(() => {
                    Object.assign(item, read);
                    if ("type" in read && read.type === "text") {
                      item.filePath = undefined;
                      item.fileName = undefined;
                      item.fileSize = undefined;
                      item.mimeType = undefined;
                    }
                  })
                )
              )
            : Effect.void,
        { concurrency: MARKDOWN_READS_AT_ONCE, discard: true }
      );
    }
    return { items, nextCursor: page.nextCursor, seen };
  });

  const seenHashes = (urls: Iterable<string>) =>
    call(() => Promise.all([...urls].map(seenHash)));

  const indexing = <T, E>(
    read: Effect.Effect<Outcome<T>, E, WorkflowServices>
  ): Effect.Effect<Outcome<T>, E | StepCallFailed, WorkflowServices> =>
    read.pipe(
      Effect.catchIf(
        (error) => !shouldRetry(error),
        (error) =>
          call(() =>
            reportBackgroundError(env, undefined, causeOf(error), {
              stage: "index",
              task: "import",
            })
          ).pipe(
            Effect.as<Outcome<T>>({
              failureClass: failureClassOf(causeOf(error), "parse_failed"),
              ok: false,
            })
          )
      )
    );

  /**
   * Indexes source page `page` into staged R2 parts. The backend records the
   * page's counts and its failed items, and the number of parts, before the
   * parts are written; a retry after that writes the same parts again.
   */
  const indexStagedPage = Effect.fn(function* (
    page: number,
    cursor: number,
    seenBefore: ReadonlySet<string>
  ) {
    const job = yield* loadJob();
    if (!job?.stagedItems) {
      return { failureClass: "missing_job", ok: false } satisfies Outcome;
    }
    const staged = job.stagedItems;
    let parts: StagedItem[][] = [];
    let firstPart = 0;
    const indexed = yield* indexing<
      { nextCursor?: number; urls: string[] },
      unknown
    >(
      Effect.gen(function* () {
        const sourceEtag = yield* bindSourceVersion(job);
        const current = yield* loadJob();
        if (!current || current.cancelRequested) {
          return { ok: true as const, urls: [] };
        }
        if (staged.pages !== page && staged.pages !== page - 1) {
          return yield* failWith("staged_page_out_of_order");
        }
        const read = yield* readPage(job, sourceEtag, cursor);
        const urls = yield* seenHashes(read.seen);
        const pending: StagedItem[] = [];
        const failed: ImportIndexItem[] = [];
        let skipped = 0;
        for (const item of read.items) {
          if (
            item.status === "pending" &&
            item.url &&
            seenBefore.has(yield* call(() => linkSeenHash(item.url as string)))
          ) {
            Object.assign(item, {
              failureCode: "SOURCE_DUPLICATE",
              failureReason: "Duplicate URL in import file",
              status: "skipped",
            });
          }
          if (item.status === "pending") {
            pending.push(withoutStatus(item));
          } else if (item.status === "failed") {
            failed.push(item);
          } else {
            skipped += 1;
          }
        }
        parts = chunkByBytes(pending, STAGED_PART_BYTES);
        firstPart =
          staged.pages === page
            ? staged.parts - parts.length + 1
            : staged.parts + 1;
        for (const chunk of chunkByBytes(
          failed,
          INSERT_BATCH_BYTES,
          IMPORT_INDEX_BATCH
        )) {
          yield* imports.recordImportFailures({
            items: chunk.map((item) => ({
              ...withoutStatus(item),
              failureCode: item.failureCode ?? "INVALID_ITEM",
              failureReason: item.failureReason ?? "Import failed",
            })),
            jobId,
          });
        }
        yield* imports.recordImportPage({
          cursor,
          failed: failed.length,
          jobId,
          nextCursor: read.nextCursor,
          page,
          parsed: read.items.length,
          parts: parts.length,
          skipped,
        });
        return read.nextCursor === null
          ? { ok: true as const, urls }
          : { nextCursor: read.nextCursor, ok: true as const, urls };
      })
    );
    // Outside `indexing`, so a failed write is retried rather than failing
    // the import.
    for (const [index, items] of (indexed.ok ? parts : []).entries()) {
      yield* call(() =>
        bucket().put(
          importStagedPartKey(job.userKeyPrefix, jobId, firstPart + index),
          JSON.stringify({ items }),
          { httpMetadata: { contentType: "application/json" } }
        )
      );
    }
    return indexed;
  });

  /**
   * A new run of a job that was indexing: rebuilds the URLs of the pages
   * before the last recorded one, and finds where that page starts, so it
   * can be staged again in case its parts were never written.
   */
  const resumeStagedIndex = (pages: number) =>
    indexing<{ cursor: number; urls: string[] }, unknown>(
      Effect.gen(function* () {
        const job = yield* loadJob();
        if (!job) {
          return { failureClass: "missing_job", ok: false as const };
        }
        const sourceEtag = yield* bindSourceVersion(job);
        const urls: string[] = [];
        let cursor = 0;
        for (let page = 1; page < pages; page += 1) {
          const read = yield* readPage(job, sourceEtag, cursor, {
            markdown: false,
          });
          if (read.nextCursor === null) {
            return yield* Effect.fail(
              new InvalidOpInput("invalid_import_cursor")
            );
          }
          urls.push(...(yield* seenHashes(read.seen)));
          cursor = read.nextCursor;
        }
        return { cursor, ok: true as const, urls };
      })
    );

  const extractFiles = (
    job: WorkflowJob,
    entries: ExtractEntry[]
  ): Effect.Effect<Outcome, unknown, WorkflowServices> => {
    if (job.mode !== "archive") {
      return Effect.succeed({ failureClass: "missing_archive", ok: false });
    }
    const needed = new Map(
      entries.map((entry) => [entry.destinationKey, entry] as const)
    );
    return Effect.gen(function* () {
      const sourceEtag = yield* bindSourceVersion(job);
      for (const entry of needed.values()) {
        yield* ensureOwned(job.userId, entry.destinationKey);
      }
      const outcome = yield* filesOp({
        op: "extract-import-files",
        params: {
          archiveKey: job.sourceKey,
          entries: [...needed.values()],
          sourceEtag,
        },
      });
      if (outcome.kind !== "ok") {
        return yield* failWith("file_extract_rejected");
      }
      for (const extracted of outcome.data) {
        if (!needed.delete(extracted.destinationKey)) {
          return yield* failWith("unexpected_extracted_file");
        }
      }
      return needed.size
        ? { failureClass: "missing_file_entry", ok: false as const }
        : { ok: true as const };
    }).pipe(
      Effect.catchIf(
        (error) => !shouldRetry(error),
        (error) =>
          Effect.succeed<Outcome>({
            failureClass: failureClassOf(causeOf(error), "file_extract_failed"),
            ok: false,
          })
      )
    );
  };

  /**
   * Extracts a batch's files; returns the ones that failed, by destination
   * key, with why. The archive op extracts all of a batch or none of it, so a
   * batch it refuses is tried again one file at a time: one bad entry fails
   * only its own card, not the others beside it.
   */
  const extractStagedFiles = Effect.fn(function* (
    job: WorkflowJob,
    entries: ExtractEntry[]
  ) {
    if (entries.length === 0) {
      return new Map<string, string>();
    }
    const whole = yield* extractFiles(job, entries);
    if (whole.ok) {
      return new Map<string, string>();
    }
    const [only] = entries;
    if (entries.length === 1 && only) {
      return new Map([[only.destinationKey, whole.failureClass]]);
    }
    const failed = new Map<string, string>();
    for (const entry of entries) {
      const one = yield* extractFiles(job, [entry]);
      if (!one.ok) {
        failed.set(entry.destinationKey, one.failureClass);
      }
    }
    return failed;
  });

  // The stored reason is for people; the failure class goes to the logs.
  const logExtractFailure = (failureClass: string, count: number) =>
    Effect.logWarning("[workflows/import] file extraction failed").pipe(
      Effect.annotateLogs({ count, failureClass, jobId })
    );

  const batchOutcome = (result: {
    failureClass?: string;
    limitReached: boolean;
    retryAt?: number;
  }): BatchOutcome | null => {
    if (result.failureClass) {
      return { failureClass: result.failureClass, kind: "failed" };
    }
    if (result.limitReached) {
      return {
        failureClass: CARD_ERROR_MESSAGES.CARD_LIMIT_REACHED,
        kind: "failed",
      };
    }
    if (result.retryAt) {
      return {
        delayMs: Math.max(1000, result.retryAt - Date.now()),
        kind: "sleep",
      };
    }
    return null;
  };

  const stagedFileKey = (job: WorkflowJob, item: StagedItem) =>
    importFileKey(
      job.userKeyPrefix,
      jobId,
      `item-${String(item.sourceIndex)}`,
      item.fileName ?? "file"
    );

  type PartReader = (
    part: number
  ) => Effect.Effect<StagedItem[], StepCallFailed | StepFailed>;

  const stagedPartReader = (job: WorkflowJob): PartReader => {
    let cached: { items: StagedItem[]; part: number } | undefined;
    return Effect.fn(function* (part: number) {
      if (cached?.part !== part) {
        const object = yield* call(() =>
          bucket().get(importStagedPartKey(job.userKeyPrefix, jobId, part))
        );
        if (!object) {
          return yield* failWith("staged_part_missing");
        }
        const { items } = yield* call(
          () => object.json() as Promise<{ items: StagedItem[] }>
        );
        cached = { items, part };
      }
      return cached.items;
    });
  };

  const nextStagedBatch = Effect.fn(function* (
    staged: StagedState,
    readPart: PartReader
  ) {
    for (
      let { part, offset } = staged;
      part <= staged.parts;
      part += 1, offset = 0
    ) {
      const items = yield* readPart(part);
      if (offset < items.length) {
        return {
          items: items.slice(offset, offset + IMPORT_CARD_BATCH),
          offset,
          part,
        };
      }
    }
    return null;
  });

  const importStagedBatches = Effect.fn(function* () {
    const startedAt = Date.now();
    let readPart: PartReader | undefined;
    while (true) {
      const job = yield* loadJob();
      if (!job?.stagedItems || job.cancelRequested) {
        return { kind: "canceled" } satisfies BatchOutcome;
      }
      readPart ??= stagedPartReader(job);
      const batch = yield* nextStagedBatch(job.stagedItems, readPart);
      if (!batch) {
        return { kind: "done" } satisfies BatchOutcome;
      }
      const fileItems = batch.items.filter((item) => item.filePath);
      const failedFiles = yield* extractStagedFiles(
        job,
        fileItems.map((item) => ({
          contentType: importStoredContentType(item),
          destinationKey: stagedFileKey(job, item),
          path: item.filePath as string,
        }))
      );
      const extractFailures: string[] = [];
      const items = batch.items.map((item) => {
        if (!item.filePath) {
          return item;
        }
        const withFile = {
          ...item,
          extractedFileKey: stagedFileKey(job, item),
        };
        const failureClass = failedFiles.get(withFile.extractedFileKey);
        if (failureClass === undefined) {
          return withFile;
        }
        extractFailures.push(failureClass);
        return {
          ...withFile,
          failureCode: "FILE_EXTRACT_FAILED",
          failureReason: FILE_EXTRACT_FAILED_REASON,
        };
      });
      yield* Effect.forEach(
        extractFailures,
        (failureClass) => logExtractFailure(failureClass, 1),
        { discard: true }
      );
      const ended = batchOutcome(
        yield* imports.createImportBatch({
          from: {
            offset: job.stagedItems.offset,
            part: job.stagedItems.part,
          },
          items,
          jobId,
          offset: batch.offset,
          part: batch.part,
        })
      );
      if (ended) {
        return ended;
      }
      if (!withinBudget(startedAt)) {
        return { kind: "more" } satisfies BatchOutcome;
      }
    }
  });

  const unclaimedStagedFiles = (job: WorkflowJob) =>
    job.stagedItems
      ? nextStagedBatch(job.stagedItems, stagedPartReader(job)).pipe(
          Effect.map((batch) =>
            (batch?.items ?? []).flatMap((item) =>
              item.filePath ? [stagedFileKey(job, item)] : []
            )
          ),
          // A finalize retried after its parts were deleted.
          Effect.orElseSucceed((): string[] => [])
        )
      : Effect.succeed<string[]>([]);

  const finalizeObjects = Effect.fn(function* () {
    const job = yield* loadJob();
    if (!job) {
      return {} as { reportKey?: string };
    }
    const keys = [
      job.sourceKey,
      ...(yield* unclaimedStagedFiles(job)),
      ...(job.stagedItems
        ? importStagedPartKeys(job.userKeyPrefix, jobId, job.stagedItems)
        : []),
    ];
    yield* call(() => queueObjectDeletions(env, keys, ops));
    if (job.failedCount === 0) {
      return {} as { reportKey?: string };
    }
    const lines = [
      "Teak import report",
      `Created: ${job.createdCount}`,
      `Skipped: ${job.skippedCount}`,
      `Failed: ${job.failedCount}`,
      "",
    ];
    let reportCursor: string | null = null;
    do {
      const page: {
        continueCursor: string;
        isDone: boolean;
        page: Array<{
          content?: string;
          failureReason?: string;
          fileName?: string;
          sourceIndex: number;
        }>;
      } = yield* imports.getFailureReportRows({
        cursor: reportCursor,
        jobId,
        limit: REPORT_PAGE_SIZE,
      });
      for (const item of page.page) {
        lines.push(
          `${item.sourceIndex + 1}. ${reportLabel(item.content || item.fileName || "Item")}: ${reportLabel(item.failureReason ?? "Import failed")}`
        );
      }
      reportCursor = page.isDone ? null : page.continueCursor;
    } while (reportCursor);
    const reportKey = importReportKey(job.userKeyPrefix, jobId);
    yield* ensureOwned(job.userId, reportKey);
    yield* call(() =>
      bucket().put(reportKey, lines.join("\n"), {
        httpMetadata: { contentType: "text/plain; charset=utf-8" },
      })
    );
    return { reportKey } as { reportKey?: string };
  });

  let settled = false;
  const finalize = Effect.fn(function* (
    status: ImportOutcome,
    failureClass?: string
  ) {
    const finalized = yield* Effect.result(
      steps.run("finalize import objects", FINALIZE_STEP, () =>
        finalizeObjects()
      )
    );
    if (Result.isFailure(finalized)) {
      yield* Effect.logError("[workflows/import] finalization failed").pipe(
        Effect.annotateLogs({
          error: errorMessage(causeOf(finalized.failure)),
          jobId,
        })
      );
    }
    const reportKey = Result.isSuccess(finalized)
      ? finalized.success.reportKey
      : undefined;
    const finalFailureClass = Result.isFailure(finalized)
      ? (failureClass ?? "import_finalization_failed")
      : failureClass;
    yield* steps.run("finish job", BACKEND_STEP, () =>
      backendCall(async () => {
        await backend.imports().finishImportJob({
          jobId,
          status,
          ...(reportKey ? { reportKey } : {}),
          ...(finalFailureClass ? { failureClass: finalFailureClass } : {}),
        });
        return null;
      })
    );
    settled = true;
    return { status };
  });

  const setPhase = (status: "importing" | "parsing", phase: string) =>
    steps.run(`set ${status} phase`, BACKEND_STEP, () =>
      backendCall(() =>
        backend.imports().setImportPhase({ jobId, phase, status })
      )
    );

  const indexSource = Effect.fn(function* (staged: StagedState) {
    let page = staged.pages;
    let cursor = staged.cursor ?? 0;
    const seen = new Set<string>();
    if (page > 0) {
      const resumed = yield* steps.run(
        "resume staged index",
        IMPORT_STEP,
        importStep(() => resumeStagedIndex(page))
      );
      if (!resumed.ok) {
        return yield* finalize("failed", resumed.failureClass);
      }
      for (const url of resumed.urls) {
        seen.add(url);
      }
      cursor = resumed.cursor;
      page -= 1;
    }
    // One durable step per source page, `index page N`: names are history.
    for (let pageNumber = page + 1; ; pageNumber += 1) {
      const indexed = yield* steps.run(
        `index page ${pageNumber}`,
        IMPORT_STEP,
        importStep(() => indexStagedPage(pageNumber, cursor, seen))
      );
      if (!indexed.ok) {
        return yield* finalize("failed", indexed.failureClass);
      }
      for (const url of indexed.urls) {
        seen.add(url);
      }
      if (indexed.nextCursor === undefined) {
        return null;
      }
      cursor = indexed.nextCursor;
    }
  });

  const body = Effect.fn("import")(function* () {
    const job = yield* steps.run("load job", BACKEND_STEP, () => loadJob());
    if (!job) {
      return yield* Effect.fail(
        new StepNonRetryable({ message: "import_job_missing" })
      );
    }
    if (TERMINAL_STATUSES.has(job.status)) {
      settled = true;
      return { status: job.status as ImportOutcome };
    }
    // Every job stages its items in R2 now; one from before that can't run.
    const staged = job.stagedItems;
    if (!staged) {
      return yield* finalize("failed", "import_job_unstaged");
    }
    if (job.status !== "importing") {
      if ((yield* setPhase("parsing", "Parsing import file")).canceled) {
        return yield* finalize("canceled");
      }
      const failed = yield* indexSource(staged);
      if (failed) {
        return failed;
      }
      if ((yield* setPhase("importing", "Importing cards")).canceled) {
        return yield* finalize("canceled");
      }
    }
    for (let round = 1; ; round += 1) {
      const outcome: BatchOutcome = yield* steps.run(
        `import cards ${round}`,
        IMPORT_STEP,
        importStep(() => importStagedBatches())
      );
      switch (outcome.kind) {
        case "canceled":
          return yield* finalize("canceled");
        case "done":
          return yield* finalize("completed");
        case "failed":
          return yield* finalize("failed", outcome.failureClass);
        case "sleep":
          yield* call(() =>
            step.sleep(`card rate limit ${round}`, outcome.delayMs)
          );
          break;
        default:
          break;
      }
    }
  });

  return runReported(
    run,
    body().pipe(
      Effect.tapCause(() =>
        settled
          ? Effect.void
          : finalize("failed", "import_workflow_failed").pipe(
              Effect.catchCause((cause) =>
                Effect.logError(
                  "[workflows/import] could not finish the job"
                ).pipe(
                  Effect.annotateLogs({
                    error: errorMessage(failureOf(cause)),
                    jobId,
                  })
                )
              )
            )
      )
    ),
    backend
  );
};
