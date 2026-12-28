import type { Doc } from "@teak/api/appApi/model";
import { RECENT_TAG_LIMIT } from "@teak/shared/tags";
import { Effect } from "effect";
import type { ReadContext } from "../reads/context";
import { readMeta } from "../vault/meta";
import { tagOperations } from "../vault/schema";
import { vaultDocument, vaultDocumentById, vaultRows } from "../vault/vaultSql";
import { TAGS_CHANGED_KEY } from "./tagRows";

type VaultReader = Pick<ReadContext, "vault">;
type TagOperationDoc = Doc<"tagOperations">;

const MAX_TAGS_LISTED = 3000;

export interface TagCountItem {
  count: number;
  label?: string;
  name: string;
}

const countTags = Effect.fnUntraced(function* (ctx: VaultReader) {
  const { sql } = ctx.vault;
  const rows = yield* vaultRows<{
    count: number;
    label: string | null;
    name: string;
  }>(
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
});

const tagsChangedAt = Effect.fnUntraced(function* (
  ctx: VaultReader
): Effect.fn.Return<number> {
  const value = yield* readMeta(ctx.vault, TAGS_CHANGED_KEY);
  return value === undefined ? 0 : Number(value);
});

export const listTagSummary = Effect.fnUntraced(function* (ctx: VaultReader) {
  return {
    ...(yield* countTags(ctx)),
    computedAt: yield* tagsChangedAt(ctx),
    isRefreshing: false,
  };
});

/** The tags someone put on cards last, newest first, as they typed them. */
const recentTags = Effect.fnUntraced(function* (ctx: VaultReader) {
  const { sql } = ctx.vault;
  // Only a person's tags have a label. Beside max(), SQLite takes `label`
  // from the row that holds the maximum.
  const rows = yield* vaultRows<{ label: string }>(
    sql`SELECT label, max(creation_time) AS added_at FROM card_search_tags WHERE label IS NOT NULL AND is_deleted IS NULL AND is_archived IS NULL GROUP BY tag ORDER BY added_at DESC, tag LIMIT ${RECENT_TAG_LIMIT}`
  );
  return rows.map(({ label }) => label);
});

export const listTags = Effect.fnUntraced(function* (ctx: VaultReader) {
  const { items, isComplete } = yield* countTags(ctx);
  return {
    items: items.map(({ name, count: n }) => ({ name, count: n })),
    isComplete,
    recent: yield* recentTags(ctx),
  };
});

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

export const getTagOperation = Effect.fnUntraced(function* (
  ctx: Pick<ReadContext, "teakUserId" | "vault">,
  operationId: string
): Effect.fn.Return<TagOperationSummary | null> {
  const operation = yield* vaultDocumentById<TagOperationDoc>(
    ctx.vault,
    tagOperations,
    operationId
  );
  return operation ? tagOperationSummary(operation) : null;
});

/** `tags:getLatestTagOperation`, for a signed-in caller. */
export const getLatestTagOperation = Effect.fnUntraced(function* (
  ctx: VaultReader
): Effect.fn.Return<TagOperationSummary | null> {
  const { sql } = ctx.vault;
  const latest = yield* vaultDocument<TagOperationDoc>(
    ctx.vault,
    tagOperations,
    sql`ORDER BY created_at DESC, creation_time DESC, id DESC LIMIT 1`
  );
  return latest ? tagOperationSummary(latest) : null;
});
