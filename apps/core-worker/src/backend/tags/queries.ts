import type { Doc } from "@teak/api/appApi/model";
import type { ReadContext } from "../reads/context";
import { readMeta } from "../vault/meta";
import { tagOperations } from "../vault/schema";
import { vaultDocument, vaultDocumentById, vaultRows } from "../vault/vaultSql";
import { TAGS_CHANGED_KEY } from "./tagRows";

// Tags: each tag's cards out of Archive and Trash, counted from their tag
// rows (`card_search_tags_tag_deleted_archived_saved`), tag operations
// (`tag/tagOperations.ts`) and `/v1`'s tag listing.

type VaultReader = Pick<ReadContext, "vault">;
type TagOperationDoc = Doc<"tagOperations">;

/** The most tags a list holds; past it the list says it is incomplete. */
const MAX_TAGS_LISTED = 3000;

export interface TagCountItem {
  count: number;
  label?: string;
  name: string;
}

/**
 * Every tag with its active cards, most first, then by name, and the casing
 * it was last typed in where that differs from its key.
 */
const countTags = (ctx: VaultReader) => {
  const { sql } = ctx.vault;
  // Each row's label is that of the tag's most recently changed row that
  // has one.
  const rows = vaultRows<{ count: number; label: string | null; name: string }>(
    sql`SELECT tag AS name, count(*) AS count, (SELECT l.label FROM card_search_tags l WHERE l.tag = card_search_tags.tag AND l.label IS NOT NULL AND l.is_deleted IS NULL AND l.is_archived IS NULL ORDER BY l.source_updated_at DESC, l.creation_time DESC LIMIT 1) AS label FROM card_search_tags WHERE is_deleted IS NULL AND is_archived IS NULL GROUP BY tag`
  );
  const items: TagCountItem[] = rows
    .map(({ name, count: n, label }) =>
      label === null || label === name
        ? { name, count: n }
        : { name, count: n, label }
    )
    .sort((left, right) =>
      left.count === right.count
        ? left.name.localeCompare(right.name)
        : right.count - left.count
    );
  return {
    items: items.slice(0, MAX_TAGS_LISTED),
    isComplete: items.length <= MAX_TAGS_LISTED,
  };
};

/** When a tag row last changed: the list's `computedAt`. */
const tagsChangedAt = (ctx: VaultReader): number => {
  const value = readMeta(ctx.vault, TAGS_CHANGED_KEY);
  return value === undefined ? 0 : Number(value);
};

/** `tags:listTagSummary`: the tag list, counted now. */
export const listTagSummary = (ctx: VaultReader) => ({
  ...countTags(ctx),
  computedAt: tagsChangedAt(ctx),
  isRefreshing: false,
});

/** `/v1/tags`: each tag's name and count. */
export const listTags = (ctx: VaultReader) => {
  const { items, isComplete } = countTags(ctx);
  return {
    items: items.map(({ name, count: n }) => ({ name, count: n })),
    isComplete,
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
  const operation = vaultDocumentById<TagOperationDoc>(
    ctx.vault,
    tagOperations,
    operationId
  );
  return operation ? tagOperationSummary(operation) : null;
};

/** `tags:getLatestTagOperation`, for a signed-in caller. */
export const getLatestTagOperation = (
  ctx: VaultReader
): TagOperationSummary | null => {
  const { sql } = ctx.vault;
  const latest = vaultDocument<TagOperationDoc>(
    ctx.vault,
    tagOperations,
    sql`ORDER BY created_at DESC, creation_time DESC, id DESC LIMIT 1`
  );
  return latest ? tagOperationSummary(latest) : null;
};
