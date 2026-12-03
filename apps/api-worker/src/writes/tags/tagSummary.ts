import type { Doc } from "@teak/convex/_generated/dataModel";
import { asc, eq } from "drizzle-orm";
import {
  tagCountDeltas,
  tagSummaryRefreshes,
  userTagCounts,
  userTagSummaries,
} from "../../vault/schema";
import type { WriteContext } from "../context";

// Tag counts and the tag summary (`tag/tagSummary.ts`). Card writes record
// count changes as `tagCountDeltas` rows, as on Convex; where Convex marks
// the summary dirty and rebuilds it 15 s later, a vault rebuilds it before
// the write commits (`refreshTagSummary`), folding the deltas into
// `userTagCounts` first. So Tags never lags a write.

type TagCountDoc = Doc<"userTagCounts">;
type DeltaDoc = Doc<"tagCountDeltas">;
type SummaryDoc = Doc<"userTagSummaries">;

const MAX_TAG_SUMMARY_ITEMS = 3000;

export type TagCountDeltas = Map<string, Map<string, number>>;

/** A casing a tag was typed in, and when its card was edited. */
export interface TagLabel {
  at: number;
  label: string;
}

export type TagLabels = Map<string, Map<string, TagLabel>>;

const laterLabel = (current: TagLabel | undefined, next: TagLabel): TagLabel =>
  current && current.at > next.at ? current : next;

export const isCountedTagRow = (
  row: Pick<Doc<"cardSearchTags">, "isArchived" | "isDeleted">
) => row.isDeleted === undefined && row.isArchived === undefined;

export const addTagCountDelta = (
  deltas: TagCountDeltas,
  userId: string,
  tag: string,
  delta: number
) => {
  const tags = deltas.get(userId) ?? new Map<string, number>();
  tags.set(tag, (tags.get(tag) ?? 0) + delta);
  deltas.set(userId, tags);
};

export const addTagLabel = (
  labels: TagLabels,
  userId: string,
  tag: string,
  label: TagLabel
) => {
  const tags = labels.get(userId) ?? new Map<string, TagLabel>();
  tags.set(tag, laterLabel(tags.get(tag), label));
  labels.set(userId, tags);
};

/** `recordTagCountDeltas`: one delta row per tag whose count or casing moved. */
export const recordTagCountDeltas = (
  ctx: WriteContext,
  deltas: TagCountDeltas,
  labels: TagLabels = new Map()
) => {
  for (const userId of new Set([...deltas.keys(), ...labels.keys()])) {
    const tagDeltas = deltas.get(userId);
    const tagLabels = labels.get(userId);
    const tags = new Set([
      ...(tagDeltas?.keys() ?? []),
      ...(tagLabels?.keys() ?? []),
    ]);
    for (const tag of tags) {
      const delta = tagDeltas?.get(tag) ?? 0;
      const label = tagLabels?.get(tag);
      if (delta !== 0 || label !== undefined) {
        ctx.docs.insert(tagCountDeltas, {
          userId,
          tag,
          delta,
          label: label?.label,
          labelAt: label?.at,
        });
      }
    }
  }
};

/**
 * `markTagSummaryDirty` (and `rearmTagSummaryRefresh`): the summary is
 * rebuilt before this write commits. Nothing is rebuilt for an account
 * being deleted.
 */
export const markTagSummaryDirty = (ctx: WriteContext) => {
  if (!ctx.account.deleting) {
    ctx.tagSummary.dirty = true;
  }
};

const countRow = (ctx: WriteContext, tag: string): TagCountDoc | null => {
  const rows = ctx.docs.decode<TagCountDoc>(
    userTagCounts,
    ctx.docs
      .select(userTagCounts)
      .where(eq(userTagCounts.tag, tag))
      .orderBy(asc(userTagCounts.creationTime))
      .limit(2)
      .values()
  );
  if (rows.length > 1) {
    throw new Error("unique() query returned more than one result");
  }
  return rows[0] ?? null;
};

/** `applyTagCounts`: adds folded deltas, and newer casings, to the counts. */
const applyTagCounts = (
  ctx: WriteContext,
  deltas: Map<string, number>,
  labels: Map<string, TagLabel>
) => {
  for (const tag of new Set([...deltas.keys(), ...labels.keys()])) {
    const delta = deltas.get(tag) ?? 0;
    const label = labels.get(tag);
    if (delta === 0 && label === undefined) {
      continue;
    }
    const row = countRow(ctx, tag);
    const newer =
      label !== undefined &&
      label.at >= (row?.labelAt ?? Number.NEGATIVE_INFINITY);
    const relabel =
      newer && (label.label !== row?.label || label.at !== row?.labelAt)
        ? { label: label.label, labelAt: label.at }
        : {};
    if (delta === 0) {
      if (row && "label" in relabel) {
        ctx.docs.patch(userTagCounts, row._id, relabel);
      }
      continue;
    }
    const count = (row?.count ?? 0) + delta;
    if (!row) {
      ctx.docs.insert(userTagCounts, {
        userId: ctx.teakUserId,
        tag,
        count,
        label: label?.label,
        labelAt: label?.at,
      });
    } else if (count === 0) {
      ctx.docs.delete(userTagCounts, row._id);
    } else {
      ctx.docs.patch(userTagCounts, row._id, { count, ...relabel });
    }
  }
};

/** `foldTagCountDeltas`, every row at once, oldest first. */
const foldTagCountDeltas = (ctx: WriteContext) => {
  const rows = ctx.docs.decode<DeltaDoc>(
    tagCountDeltas,
    ctx.docs
      .select(tagCountDeltas)
      .where(eq(tagCountDeltas.userId, ctx.teakUserId))
      .orderBy(asc(tagCountDeltas.creationTime))
      .values()
  );
  const totals = new Map<string, number>();
  const labels = new Map<string, TagLabel>();
  for (const row of rows) {
    totals.set(row.tag, (totals.get(row.tag) ?? 0) + row.delta);
    if (row.label !== undefined) {
      labels.set(
        row.tag,
        laterLabel(labels.get(row.tag), {
          label: row.label,
          at: row.labelAt ?? row._creationTime,
        })
      );
    }
    ctx.docs.delete(tagCountDeltas, row._id);
  }
  applyTagCounts(ctx, totals, labels);
};

const sortTagCounts = <T extends { count: number; name: string }>(items: T[]) =>
  items.sort((left, right) =>
    left.count === right.count
      ? left.name.localeCompare(right.name)
      : right.count - left.count
  );

/**
 * `recomputeTagSummary`, in place: claims the pending refresh, folds the
 * deltas, and writes the summary from the counts.
 */
export const refreshTagSummary = (ctx: WriteContext) => {
  if (ctx.account.closed) {
    return;
  }
  const [pending] = ctx.docs.decode<Doc<"tagSummaryRefreshes">>(
    tagSummaryRefreshes,
    ctx.docs
      .select(tagSummaryRefreshes)
      .where(eq(tagSummaryRefreshes.userId, ctx.teakUserId))
      .orderBy(asc(tagSummaryRefreshes.creationTime))
      .limit(1)
      .values()
  );
  if (pending) {
    ctx.docs.delete(tagSummaryRefreshes, pending._id);
  }
  foldTagCountDeltas(ctx);
  const counts = ctx.docs.decode<TagCountDoc>(
    userTagCounts,
    ctx.docs
      .select(userTagCounts)
      .where(eq(userTagCounts.userId, ctx.teakUserId))
      .orderBy(asc(userTagCounts.tag), asc(userTagCounts.creationTime))
      .values()
  );
  const totals = new Map<string, number>();
  const labels = new Map<string, string>();
  for (const row of counts) {
    if (row.count <= 0) {
      continue;
    }
    totals.set(row.tag, (totals.get(row.tag) ?? 0) + row.count);
    if (row.label !== undefined) {
      labels.set(row.tag, row.label);
    }
  }
  const items = sortTagCounts(
    Array.from(totals, ([name, count]) => {
      const label = labels.get(name);
      return label === undefined || label === name
        ? { name, count }
        : { name, count, label };
    })
  );
  const value = {
    userId: ctx.teakUserId,
    items: items.slice(0, MAX_TAG_SUMMARY_ITEMS),
    isComplete: items.length <= MAX_TAG_SUMMARY_ITEMS,
    computedAt: ctx.now,
  };
  const [existing] = ctx.docs.decode<SummaryDoc>(
    userTagSummaries,
    ctx.docs
      .select(userTagSummaries)
      .where(eq(userTagSummaries.userId, ctx.teakUserId))
      .orderBy(asc(userTagSummaries.creationTime))
      .limit(1)
      .values()
  );
  if (existing && existing.computedAt > ctx.now) {
    return;
  }
  if (existing) {
    ctx.docs.replace(userTagSummaries, existing._id, value);
  } else {
    ctx.docs.insert(userTagSummaries, value);
  }
};
