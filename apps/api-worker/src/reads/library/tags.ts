import type { Doc } from "@teak/convex/_generated/dataModel";
import { and, asc, desc, eq, gt, isNull } from "drizzle-orm";
import {
  cardSearchTags,
  tagOperations,
  tagSummaryRefreshes,
  userTagSummaries,
} from "../../vault/schema";
import type { ReadContext } from "../context";
import { documentFrom } from "../documents";

// Tags: the stored tag summary (`tag/tagSummary.ts`), tag operations
// (`tag/tagOperations.ts`) and `/v1`'s tag listing (`tag/tagListing.ts`).

type VaultReader = Pick<ReadContext, "vault">;
type TagOperationDoc = Doc<"tagOperations">;
type TagSummaryDoc = Doc<"userTagSummaries">;

/** `TAG_SUMMARY_STALE_MS`: a refresh or rebuild this late has stalled. */
const TAG_SUMMARY_STALE_MS = 5 * 60_000;
/** `MAX_TAG_ROWS_READ`. */
const MAX_TAG_ROWS_READ = 8000;
/** `MAX_TAGS_READ`. */
const MAX_TAGS_READ = 500;

/** The user's tag summary (`by_userId`, first). */
const readTagSummary = (ctx: VaultReader): TagSummaryDoc | null =>
  documentFrom<TagSummaryDoc>(
    userTagSummaries,
    ctx.vault
      .select()
      .from(userTagSummaries)
      .orderBy(asc(userTagSummaries.creationTime), asc(userTagSummaries.id))
      .limit(1)
      .values()
  );

/** `pendingRefresh`: the waiting summary refresh, if any. */
const pendingRefresh = (ctx: VaultReader): { dueAt: number } | null =>
  ctx.vault
    .select({ dueAt: tagSummaryRefreshes.dueAt })
    .from(tagSummaryRefreshes)
    .orderBy(asc(tagSummaryRefreshes.creationTime), asc(tagSummaryRefreshes.id))
    .limit(1)
    .get() ?? null;

/** `tags:listTagSummary`, for a signed-in caller. */
export const listTagSummary = (ctx: Pick<ReadContext, "now" | "vault">) => {
  const summary = readTagSummary(ctx);
  if (!summary) {
    return null;
  }
  const pending = pendingRefresh(ctx);
  const waiting =
    pending !== null && pending.dueAt + TAG_SUMMARY_STALE_MS > ctx.now;
  const rebuilding =
    summary.refreshingSince !== undefined &&
    summary.refreshingSince + TAG_SUMMARY_STALE_MS > ctx.now;
  return {
    items: summary.items,
    isComplete: summary.isComplete,
    computedAt: summary.computedAt,
    isRefreshing: waiting || rebuilding,
  };
};

/** `TagOperationSummary`. */
export interface TagOperationSummary {
  _id: string;
  changed: number;
  completedAt?: number;
  createdAt: number;
  error?: string;
  from: string;
  kind: TagOperationDoc["kind"];
  processed: number;
  status: TagOperationDoc["status"];
  to?: string;
  total: number;
  updatedAt: number;
}

/** `toTagOperationSummary`. */
const tagOperationSummary = (
  operation: TagOperationDoc
): TagOperationSummary => ({
  _id: operation._id,
  kind: operation.kind,
  from: operation.from,
  ...(operation.to === undefined ? {} : { to: operation.to }),
  status: operation.status,
  total: operation.total,
  processed: operation.processed,
  changed: operation.changed,
  ...(operation.error === undefined ? {} : { error: operation.error }),
  createdAt: operation.createdAt,
  updatedAt: operation.updatedAt,
  ...(operation.completedAt === undefined
    ? {}
    : { completedAt: operation.completedAt }),
});

/** `getTagOperationForUser`. */
export const getTagOperation = (
  ctx: Pick<ReadContext, "teakUserId" | "vault">,
  operationId: string
): TagOperationSummary | null => {
  const operation = documentFrom<TagOperationDoc>(
    tagOperations,
    ctx.vault
      .select()
      .from(tagOperations)
      .where(eq(tagOperations.id, operationId))
      .limit(1)
      .values()
  );
  return operation && operation.userId === ctx.teakUserId
    ? tagOperationSummary(operation)
    : null;
};

/** `tags:getLatestTagOperation`, for a signed-in caller. */
export const getLatestTagOperation = (
  ctx: VaultReader,
  userId: string
): TagOperationSummary | null => {
  const latest = documentFrom<TagOperationDoc>(
    tagOperations,
    ctx.vault
      .select()
      .from(tagOperations)
      .where(eq(tagOperations.userId, userId))
      .orderBy(
        desc(tagOperations.createdAt),
        desc(tagOperations.creationTime),
        desc(tagOperations.id)
      )
      .limit(1)
      .values()
  );
  return latest ? tagOperationSummary(latest) : null;
};

export interface TagCountItem {
  count: number;
  name: string;
}

const byCountThenName = (left: TagCountItem, right: TagCountItem) =>
  left.count === right.count
    ? left.name.localeCompare(right.name)
    : right.count - left.count;

/**
 * `countTagsLive`: each tag's active cards, within the same row and tag
 * budgets, so it stops where Convex's count stops.
 */
const countTagsLive = (ctx: VaultReader) => {
  const counts: TagCountItem[] = [];
  let budget = MAX_TAG_ROWS_READ;
  let tagsLeft = MAX_TAGS_READ;
  let isComplete = true;
  let previousTag: string | undefined;

  const nextTag = (afterTag: string | undefined) =>
    ctx.vault
      .select({ tag: cardSearchTags.tag })
      .from(cardSearchTags)
      .where(
        afterTag === undefined ? undefined : gt(cardSearchTags.tag, afterTag)
      )
      .orderBy(asc(cardSearchTags.tag))
      .limit(1)
      .get();

  while (isComplete) {
    if (tagsLeft <= 0) {
      isComplete = nextTag(previousTag) === undefined;
      break;
    }
    tagsLeft -= 1;
    const next = nextTag(previousTag);
    if (!next) {
      break;
    }
    budget -= 1;
    previousTag = next.tag;
    // Every active row is one read, up to what the budget has left.
    const active = ctx.vault
      .select({ id: cardSearchTags.id })
      .from(cardSearchTags)
      .where(
        and(
          eq(cardSearchTags.tag, next.tag),
          isNull(cardSearchTags.isDeleted),
          isNull(cardSearchTags.isArchived)
        )
      )
      .limit(Math.max(0, budget) + 1)
      .all().length;
    const count = Math.min(active, Math.max(0, budget));
    if (active > count) {
      isComplete = false;
    }
    budget -= count;
    if (count > 0) {
      counts.push({ name: next.tag, count });
    }
    if (budget <= 0) {
      isComplete = false;
    }
  }
  return { items: counts.sort(byCountThenName), isComplete };
};

const byKey = (items: readonly TagCountItem[]): TagCountItem[] =>
  items.map(({ name, count }) => ({ name, count }));

/**
 * `listTagsForUser`: a settled summary, else a live count, else the summary
 * as it stands. `requestSummary` means Convex would ask for a first summary
 * here, a write teak-api leaves to the writes port.
 */
export const listTags = (ctx: VaultReader) => {
  const summary = readTagSummary(ctx);
  if (summary?.isComplete && !pendingRefresh(ctx)) {
    return {
      items: byKey(summary.items as TagCountItem[]),
      isComplete: true,
      requestSummary: false,
    };
  }
  const live = countTagsLive(ctx);
  if (live.isComplete) {
    return { ...live, requestSummary: false };
  }
  return summary
    ? {
        items: byKey(summary.items as TagCountItem[]),
        isComplete: summary.isComplete,
        requestSummary: false,
      }
    : { ...live, requestSummary: true };
};
