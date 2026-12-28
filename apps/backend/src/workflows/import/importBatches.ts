import { CARD_ERROR_MESSAGES } from "@teak/shared/constants";
import { Clock, Effect } from "effect";
import { withinBudget } from "../deps";
import {
  call,
  causeOf,
  type StepCallFailed,
  type StepFailed,
  type WorkflowServices,
} from "../step";
import { IMPORT_CARD_BATCH } from "./constants";
import {
  importFileKey,
  importStagedPartKey,
  importStoredContentType,
} from "./importFiles";
import {
  type ImportRun,
  type WorkflowJob,
  type StagedState,
  type StagedItem,
  type Outcome,
  failureClassOf,
} from "./importRun";

interface ExtractEntry {
  contentType: string;
  destinationKey: string;
  path: string;
}

export type BatchOutcome =
  | { kind: "canceled" }
  | { kind: "done" }
  | { failureClass: string; kind: "failed" }
  | { kind: "more" }
  | { delayMs: number; kind: "sleep" };

export const FILE_EXTRACT_FAILED_REASON =
  "This file couldn't be imported from the archive. Upload it on its own.";

/** Makes cards of the staged items, a batch at a time. */
export const importBatches = (run: ImportRun) => {
  const {
    bindSourceVersion,
    bucket,
    ensureOwned,
    failWith,
    imports,
    jobId,
    loadJob,
    ops,
    shouldRetry,
  } = run;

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
      const outcome = yield* ops({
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

  const logExtractFailure = (failureClass: string, count: number) =>
    Effect.logWarning("[workflows/import] file extraction failed").pipe(
      Effect.annotateLogs({ count, failureClass, jobId })
    );

  const batchOutcome = (
    now: number,
    result: {
      failureClass?: string;
      limitReached: boolean;
      retryAt?: number;
    }
  ): BatchOutcome | null => {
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
        delayMs: Math.max(1000, result.retryAt - now),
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
    const startedAt = yield* Clock.currentTimeMillis;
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
        yield* Clock.currentTimeMillis,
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
      if (!(yield* withinBudget(startedAt))) {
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
          Effect.orElseSucceed((): string[] => [])
        )
      : Effect.succeed<string[]>([]);

  return { importStagedBatches, unclaimedStagedFiles };
};
