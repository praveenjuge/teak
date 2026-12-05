import type { Doc } from "@teak/convex/_generated/dataModel";
import type { CardType } from "@teak/convex/shared/constants";
import { MAX_PINNED_CARDS } from "@teak/convex/shared/pins";
import { and, eq } from "drizzle-orm";
import { ReadError } from "../../reads/appApi";
import { cards, importJobItems, importJobs } from "../../vault/schema";
import {
  createCardForUser,
  findCardByUrl,
} from "../../writes/cards/createCard";
import { readPinnedCards } from "../../writes/cards/pins";
import type { WriteContext } from "../../writes/context";
import { insertImportedHighlights } from "../../writes/highlights/highlights";
import { queueBackendEvent, queueObjectDeletion } from "../../writes/outbox";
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

/** One item as the Workflow sends it (`importItemFields`). */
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
  highlights?: Array<{ note?: string; quote: string }>;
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

const loadStagedJob = (ctx: WriteContext, jobId: string) => {
  const job = ctx.docs.get<ImportJobDoc>(importJobs, jobId);
  if (!job) {
    throw new Error("Import job not found");
  }
  if (!job.stagedItems) {
    throw new Error("import_not_staged");
  }
  return { job, staged: job.stagedItems };
};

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
    jobId: job._id,
    userId: job.userId,
    createdAt: ctx.now,
    updatedAt: ctx.now,
  });

/** `recordFailures`: a source page's failed items; a replay adds none. */
export const recordFailures = (
  ctx: WriteContext,
  {
    items,
    jobId,
  }: {
    items: (ImportItem & { failureCode: string; failureReason: string })[];
    jobId: string;
  }
): null => {
  const { job } = loadStagedJob(ctx, jobId);
  assertAccountNotDeleting(ctx);
  for (const item of items) {
    const [exists] = ctx.vault
      .select({ id: importJobItems.id })
      .from(importJobItems)
      .where(
        and(
          eq(importJobItems.jobId, jobId),
          eq(importJobItems.sourceIndex, item.sourceIndex)
        )
      )
      .limit(1)
      .all();
    if (!exists) {
      insertFailedItem(ctx, job, item);
    }
  }
  return null;
};

/**
 * `recordPage`: counts one source page and the staged parts it writes next,
 * before they are written, so every cleanup knows their keys. Pages come in
 * order; a replayed page changes nothing.
 */
export const recordPage = (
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
): null => {
  const { job, staged } = loadStagedJob(ctx, args.jobId);
  assertAccountNotDeleting(ctx);
  if (staged.pages >= args.page) {
    return null;
  }
  if (staged.pages !== args.page - 1 || staged.cursor !== args.cursor) {
    throw new Error("staged_page_out_of_order");
  }
  ctx.docs.patch(importJobs, args.jobId, {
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
};

type ImportCardOutcome =
  | { cardId: string; kind: "created" }
  | { kind: "duplicate" }
  | { code?: string; kind: "error"; message?: string; retryAt?: number };

/** `errorData`: a refusal's code, message and retry time. */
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

/**
 * `restoreImportedPin`: a Teak archive's pinned card is pinned where it was,
 * while there's room.
 */
const restoreImportedPin = (
  ctx: WriteContext,
  cardId: string,
  pinPosition: number
) => {
  if (readPinnedCards(ctx).length < MAX_PINNED_CARDS) {
    ctx.docs.patch(cards, cardId, { pinPosition });
  }
};

/**
 * `createImportedCard`: a card for one staged item, unless its link is
 * already saved. A card that fails leaves nothing behind (its savepoint,
 * where Convex deletes it by hand), and the folders it would have made are
 * forgotten by the batch's cache too.
 */
const createImportedCard = (
  ctx: WriteContext,
  job: ImportJobDoc,
  item: ImportItem & { extractedFileKey?: string },
  folderCache: ImportFolderCache
): ImportCardOutcome => {
  if (item.url && findCardByUrl(ctx, item.url, false)) {
    return { kind: "duplicate" };
  }
  const cached = snapshotImportFolderCache(folderCache);
  let cardId: string;
  try {
    ({ cardId } = ctx.savepoint(() =>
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
    ));
  } catch (error) {
    restoreImportFolderCache(folderCache, cached);
    return { kind: "error", ...errorData(error) };
  }
  if (item.highlights?.length) {
    insertImportedHighlights(
      ctx,
      { _id: cardId as Doc<"cards">["_id"], userId: ctx.teakUserId },
      item.highlights
    );
  }
  if (item.importedPinPosition !== undefined && item.isArchived !== true) {
    restoreImportedPin(ctx, cardId, item.importedPinPosition);
  }
  return { kind: "created", cardId };
};

export interface CreateBatchResult {
  failureClass?: "identity_mapping_unavailable";
  limitReached: boolean;
  retryAt?: number;
}

/**
 * `createBatch`: cards for a batch of staged items, all from part `part`
 * starting at `offset`. It runs only while the job is still at `from`, so a
 * replayed batch creates nothing twice, and moves the job past the items it
 * handled. An item that arrives with a failure is recorded as failed.
 */
export const createBatch = (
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
): CreateBatchResult => {
  const { job, staged } = loadStagedJob(ctx, jobId);
  if (
    job.cancelRequested ||
    staged.part !== from.part ||
    staged.offset !== from.offset
  ) {
    return { limitReached: false };
  }
  // `resolveStoredUserId`: the vault's owner is the job's.
  if (job.userId !== ctx.teakUserId) {
    return {
      limitReached: false,
      failureClass: "identity_mapping_unavailable",
    };
  }
  let created = 0;
  let skipped = 0;
  let failed = 0;
  const unclaimed: string[] = [];
  const settle = (phase?: string) => {
    ctx.docs.patch(importJobs, jobId, {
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
    queueObjectDeletion(ctx, unclaimed);
  };
  const folderCache = newImportFolderCache();
  for (const { extractedFileKey, ...item } of items) {
    if (item.failureCode) {
      insertFailedItem(ctx, job, {
        ...item,
        failureCode: item.failureCode,
        failureReason: item.failureReason ?? "Import failed",
      });
      failed += 1;
      unclaimed.push(...(extractedFileKey ? [extractedFileKey] : []));
      continue;
    }
    const outcome = createImportedCard(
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
      settle("Waiting for card rate limit");
      return {
        retryAt: outcome.retryAt ?? ctx.now + 60_000,
        limitReached: false,
      };
    }
    insertFailedItem(ctx, job, {
      ...item,
      failureCode: outcome.code ?? "CREATE_FAILED",
      failureReason: outcome.message ?? "Import failed",
    });
    failed += 1;
    unclaimed.push(...(extractedFileKey ? [extractedFileKey] : []));
    if (outcome.code === "CARD_LIMIT_REACHED") {
      settle();
      queueBackendEvent(ctx, "card_limit_reached", ctx.teakUserId, {
        source: "import",
      });
      return { limitReached: true };
    }
  }
  settle();
  return { limitReached: false };
};
