import type { CardType } from "@teak/shared/constants";
import { MAX_PINNED_CARDS } from "@teak/shared/cards/pins";
import { Effect, Result } from "effect";
import {
  createCardForUser,
  findCardByUrl,
} from "../../../backend/cards/createCard";
import { readPinnedCards } from "../../../backend/cards/pins";
import type { Doc } from "../../../backend/documents/model";
import { insertImportedHighlights } from "../../../backend/highlights/highlights";
import { ReadError } from "../../../backend/reads/appApi";
import {
  cards,
  importJobItems,
  importJobs,
} from "../../../backend/vault/schema";
import { outcomeOf, vaultRows } from "../../../backend/vault/vaultSql";
import type { WriteContext } from "../../../backend/writes/context";
import {
  queueBackendEvent,
  queueObjectDeletion,
} from "../../../backend/writes/outbox";
import { importedBookmarkTitle } from "./constants";
import {
  getOrCreateImportFolderIds,
  type ImportFolderCache,
  newImportFolderCache,
  restoreImportFolderCache,
  snapshotImportFolderCache,
} from "./folders";
import { assertAccountNotDeleting, type ImportJobDoc } from "./jobs";

// The import Workflow's staging (`import/staging.ts`, `import/items.ts`):
// it keeps the items it reads in R2 and tells the vault each source page it
// counted, the items that failed, and each batch of staged items to make
// cards from. The job keeps the counts and the position; a failed item
// keeps a row, which the failure samples and the report read.

type ImportItemDoc = Doc<"importJobItems">;
type Color = NonNullable<ImportItemDoc["colors"]>[number];

export interface ImportItem {
  colors?: Color[];
  content: string;
  duration?: number;
  failureCode?: string;
  failureReason?: string;
  fileName?: string;
  filePath?: string;
  fileSize?: number;
  folders?: string[];
  height?: number;
  /** A link's highlights in the source; never stored on the item. */
  highlights?: { note?: string; quote: string }[];
  importedCompletedAt?: number;
  importedCreatedAt?: number;
  importedPinPosition?: number;
  importedSavedAt?: number;
  isArchived?: boolean;
  isFavorited?: boolean;
  metadataTitle?: string;
  mimeType?: string;
  notes?: string;
  sourceIndex: number;
  tags?: string[];
  type: CardType;
  url?: string;
  width?: number;
}

const loadStagedJob = Effect.fnUntraced(function* (
  ctx: WriteContext,
  jobId: string
) {
  const job = yield* ctx.docs.get<ImportJobDoc>(importJobs, jobId);
  if (!job) {
    return yield* Effect.die(new Error("Import job not found"));
  }
  if (!job.stagedItems) {
    return yield* Effect.die(new Error("import_not_staged"));
  }
  return { job, staged: job.stagedItems };
});

const insertFailedItem = (
  ctx: WriteContext,
  job: ImportJobDoc,
  {
    highlights: _highlights,
    ...item
  }: ImportItem & { failureCode: string; failureReason: string }
) =>
  ctx.docs.insert(importJobItems, {
    ...item,
    status: "failed",
    jobId: job.id,
    createdAt: ctx.now,
    updatedAt: ctx.now,
  });

/** `recordFailures`: a source page's failed items; a replay adds none. */
export const recordFailures = Effect.fnUntraced(function* (
  ctx: WriteContext,
  {
    items,
    jobId,
  }: {
    items: (ImportItem & { failureCode: string; failureReason: string })[];
    jobId: string;
  }
): Effect.fn.Return<null, ReadError> {
  const { job } = yield* loadStagedJob(ctx, jobId);
  yield* assertAccountNotDeleting(ctx);
  for (const item of items) {
    const [exists] = yield* vaultRows<{ id: string }>(
      ctx.vault.sql<{
        id: string;
      }>`SELECT id FROM import_job_items WHERE job_id = ${jobId} AND source_index = ${item.sourceIndex} LIMIT 1`
    );
    if (!exists) {
      yield* insertFailedItem(ctx, job, item);
    }
  }
  return null;
});

export const recordPage = Effect.fnUntraced(function* (
  ctx: WriteContext,
  args: {
    cursor: number;
    failed: number;
    jobId: string;
    nextCursor: number | null;
    page: number;
    parsed: number;
    parts: number;
    skipped: number;
  }
): Effect.fn.Return<null, ReadError> {
  const { job, staged } = yield* loadStagedJob(ctx, args.jobId);
  yield* assertAccountNotDeleting(ctx);
  if (staged.pages >= args.page) {
    return null;
  }
  if (staged.pages !== args.page - 1 || staged.cursor !== args.cursor) {
    return yield* Effect.die(new Error("staged_page_out_of_order"));
  }
  yield* ctx.docs.patch(importJobs, args.jobId, {
    parsedCount: job.parsedCount + args.parsed,
    processedCount: job.processedCount + args.skipped + args.failed,
    skippedCount: job.skippedCount + args.skipped,
    failedCount: job.failedCount + args.failed,
    stagedItems: {
      ...staged,
      pages: args.page,
      parts: staged.parts + args.parts,
      cursor: args.nextCursor,
    },
    updatedAt: ctx.now,
  });
  return null;
});

type ImportCardOutcome =
  | { cardId: string; kind: "created" }
  | { kind: "duplicate" }
  | { code?: string; kind: "error"; message?: string; retryAt?: number };

const errorData = (error: unknown) => {
  if (
    error instanceof ReadError &&
    error.data &&
    typeof error.data === "object" &&
    !Array.isArray(error.data)
  ) {
    return error.data as { code?: string; message?: string; retryAt?: number };
  }
  return { message: error instanceof Error ? error.message : "Import failed" };
};

const restoreImportedPin = Effect.fnUntraced(function* (
  ctx: WriteContext,
  cardId: string,
  pinPosition: number
) {
  if ((yield* readPinnedCards(ctx)).length < MAX_PINNED_CARDS) {
    yield* ctx.docs.patch(cards, cardId, { pinPosition });
  }
});

/**
 * `createImportedCard`: a card for one staged item, unless its link is
 * already saved. A card that fails leaves nothing behind (its savepoint),
 * and the folders it would have made are
 * forgotten by the batch's cache too.
 */
const createImportedCard = Effect.fnUntraced(function* (
  ctx: WriteContext,
  job: ImportJobDoc,
  item: ImportItem & { extractedFileKey?: string },
  folderCache: ImportFolderCache
): Effect.fn.Return<ImportCardOutcome> {
  if (item.url && (yield* findCardByUrl(ctx, item.url, false))) {
    return { kind: "duplicate" };
  }
  const cached = snapshotImportFolderCache(folderCache);
  const created = yield* outcomeOf(
    ctx.savepoint(
      createCardForUser(
        ctx,
        {
          type: item.type,
          content: item.content,
          url: item.url,
          tags: item.tags,
          notes: item.notes,
          colors: item.colors,
          fileKey: item.extractedFileKey,
          metadata: item.extractedFileKey
            ? {
                fileName: item.fileName,
                fileSize: item.fileSize,
                mimeType: item.mimeType,
                duration: item.duration,
                width: item.width,
                height: item.height,
              }
            : undefined,
        },
        {
          importedVisibleFields: {
            createdAt: item.importedCreatedAt,
            savedAt: item.importedSavedAt,
            completedAt: item.importedCompletedAt,
            isFavorited: item.isFavorited,
            isArchived: item.isArchived === true,
            metadataTitle: importedBookmarkTitle(job.mode, item),
          },
          resolveFolderIds: item.folders?.length
            ? () =>
                getOrCreateImportFolderIds(ctx, item.folders ?? [], folderCache)
            : undefined,
          // An import never moves a card already in Teak: duplicates are
          // skipped above, and a card made here keeps the archive's order.
          skipResave: true,
          source: "import",
        }
      )
    )
  );
  if (Result.isFailure(created)) {
    const error = created.failure;
    restoreImportFolderCache(folderCache, cached);
    return { kind: "error", ...errorData(error) };
  }
  const { cardId } = created.success;
  if (item.highlights?.length) {
    yield* insertImportedHighlights(
      ctx,
      { id: cardId as Doc<"cards">["id"] },
      item.highlights
    );
  }
  if (item.importedPinPosition !== undefined && item.isArchived !== true) {
    yield* restoreImportedPin(ctx, cardId, item.importedPinPosition);
  }
  return { kind: "created", cardId };
});

export interface CreateBatchResult {
  limitReached: boolean;
  retryAt?: number;
}

export const createBatch = Effect.fnUntraced(function* (
  ctx: WriteContext,
  {
    from,
    items,
    jobId,
    offset,
    part,
  }: {
    from: { offset: number; part: number };
    items: (ImportItem & { extractedFileKey?: string })[];
    jobId: string;
    offset: number;
    part: number;
  }
): Effect.fn.Return<CreateBatchResult> {
  const { job, staged } = yield* loadStagedJob(ctx, jobId);
  if (
    job.cancelRequested ||
    staged.part !== from.part ||
    staged.offset !== from.offset
  ) {
    return { limitReached: false };
  }
  let created = 0;
  let skipped = 0;
  let failed = 0;
  const unclaimed: string[] = [];
  const settle = Effect.fnUntraced(function* (phase?: string) {
    yield* ctx.docs.patch(importJobs, jobId, {
      processedCount: job.processedCount + created + skipped + failed,
      createdCount: job.createdCount + created,
      skippedCount: job.skippedCount + skipped,
      failedCount: job.failedCount + failed,
      stagedItems: {
        ...staged,
        part,
        offset: offset + created + skipped + failed,
      },
      ...(phase ? { phase } : {}),
      updatedAt: ctx.now,
    });
    yield* queueObjectDeletion(ctx, unclaimed);
  });
  const folderCache = newImportFolderCache();
  for (const { extractedFileKey, ...item } of items) {
    if (item.failureCode) {
      yield* insertFailedItem(ctx, job, {
        ...item,
        failureCode: item.failureCode,
        failureReason: item.failureReason ?? "Import failed",
      });
      failed += 1;
      unclaimed.push(...(extractedFileKey ? [extractedFileKey] : []));
      continue;
    }
    const outcome = yield* createImportedCard(
      ctx,
      job,
      { ...item, extractedFileKey },
      folderCache
    );
    if (outcome.kind === "created") {
      created += 1;
      continue;
    }
    if (outcome.kind === "duplicate") {
      skipped += 1;
      unclaimed.push(...(extractedFileKey ? [extractedFileKey] : []));
      continue;
    }
    if (outcome.code === "RATE_LIMITED") {
      yield* settle("Waiting for card rate limit");
      return {
        retryAt: outcome.retryAt ?? ctx.now + 60_000,
        limitReached: false,
      };
    }
    yield* insertFailedItem(ctx, job, {
      ...item,
      failureCode: outcome.code ?? "CREATE_FAILED",
      failureReason: outcome.message ?? "Import failed",
    });
    failed += 1;
    unclaimed.push(...(extractedFileKey ? [extractedFileKey] : []));
    if (outcome.code === "CARD_LIMIT_REACHED") {
      yield* settle();
      yield* queueBackendEvent(ctx, "card_limit_reached", ctx.teakUserId, {
        source: "import",
      });
      return { limitReached: true };
    }
  }
  yield* settle();
  return { limitReached: false };
});
