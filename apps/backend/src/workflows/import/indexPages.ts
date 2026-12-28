import { isMarkdownFileName } from "@teak/shared/text/markdown";
import { urlKey } from "@teak/shared/utils/urlKey";
import { Effect } from "effect";
import { InvalidOpInput } from "../../ops/opFailure";
import { sha256Hex } from "../../services/crypto";
import { reportBackgroundError } from "../../telemetry/telemetry";
import {
  call,
  causeOf,
  type StepCallFailed,
  type WorkflowServices,
} from "../step";
import { IMPORT_INDEX_BATCH, type ImportMode } from "./constants";
import { importStagedPartKey } from "./importFiles";
import { type ImportIndexItem, normalizeIndexItem } from "./indexItems";
import { importIndexFailureClass } from "./source";
import { assertImportCardCount } from "./validate";
import {
  type ImportRun,
  type WorkflowJob,
  type StagedItem,
  type Outcome,
  failureClassOf,
} from "./importRun";

const INSERT_BATCH_BYTES = 2 * 1024 * 1024;
export const STAGED_PART_BYTES = 8 * 1024 * 1024;
const MARKDOWN_READS_AT_ONCE = 8;
const encoder = new TextEncoder();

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

const seenHash = (key: string) =>
  sha256Hex(key).pipe(Effect.map((hash) => hash.slice(0, 32)));
const linkSeenHash = (url: string) => seenHash(urlKey(url) ?? url);

const withoutStatus = <T extends { status: string }>({
  status: _status,
  ...rest
}: T): Omit<T, "status"> => rest;

/** Reads the source's index into staged R2 parts, page by page. */
export const indexPages = (run: ImportRun) => {
  const {
    bindSourceVersion,
    bucket,
    env,
    failWith,
    imports,
    jobId,
    loadJob,
    ops,
    shouldRetry,
  } = run;

  const readIndexPage = Effect.fn(function* (
    job: WorkflowJob,
    cursor: number,
    sourceEtag: string
  ) {
    const outcome = yield* ops({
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
    const outcome = yield* ops({
      op: "read-import-markdown",
      params: { path, sourceEtag, sourceKey: job.sourceKey },
    });
    if (outcome.kind !== "ok") {
      return yield* failWith("markdown_source_unavailable");
    }
    return outcome.data;
  });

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
    Effect.forEach(urls, seenHash, { concurrency: 12 });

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
            seenBefore.has(yield* linkSeenHash(item.url))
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

  return { indexStagedPage, resumeStagedIndex };
};
