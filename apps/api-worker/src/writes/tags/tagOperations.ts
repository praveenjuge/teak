import type { Doc } from "@teak/convex/_generated/dataModel";
import { renameTagInSearchQuery } from "@teak/convex/shared/search/qualifiers";
import {
  explainInvalidTagName,
  explainInvalidTagSource,
  rewriteTagList,
  TAG_ERROR_MESSAGES,
  TAG_OPERATION_COUNT_LIMIT,
  TAG_OPERATION_STALL_MS,
  type TagOperationKind,
  type TagRewrite,
  tagExistsMessage,
  tagKey,
} from "@teak/convex/shared/tags";
import { and, asc, eq, sql } from "drizzle-orm";
import { readLiveFolders } from "../../reads/library/folders";
import {
  getTagOperation,
  type TagOperationSummary,
} from "../../reads/library/tags";
import {
  cardSearchTagSyncStates,
  cardSearchTags,
  cards,
  folders,
  tagOperations,
  userTagSummaries,
} from "../../vault/schema";
import { patchCard } from "../cards/cardWrites";
import { refuse, type WriteContext } from "../context";
import type { Fields } from "../store";
import { markTagSummaryDirty } from "./tagSummary";

// Renaming, merging and deleting a tag across the library
// (`tag/tagOperations.ts`), and asking for a first tag summary
// (`tag/tagSummary.ts`). An operation pages through the tag's rows 25 cards
// at a time; on Convex each batch is a scheduled mutation, here the next
// batch is one of the write's follow-ups (`ctx.schedule`), so a pass runs
// whole inside the write. The next pass, 2 s later, is a vault task
// (`ctx.later`), as Convex's delayed batch is.

type CardDoc = Doc<"cards">;
type FolderDoc = Doc<"folders">;
type OperationDoc = Doc<"tagOperations">;
type TagDoc = Doc<"cardSearchTags">;

export const TAG_OPERATION_BATCH_SIZE = 25;
export const TAG_OPERATION_MAX_PASSES = 4;
export const TAG_OPERATION_PASS_DELAY_MS = 2000;
export const TAG_OPERATION_MAX_SYNC_WAITS = 15;

/** The vault task that runs a later pass (src/writes/tags/tasks.ts). */
export const TAG_OPERATION_BATCH_TASK = "tags.runTagOperationBatch";

export interface StartTagOperationArgs {
  from: string;
  kind: TagOperationKind;
  to?: string;
}

const hasPendingTagSync = (ctx: WriteContext, userId: string) =>
  ctx.vault
    .select({ id: cardSearchTagSyncStates.id })
    .from(cardSearchTagSyncStates)
    .where(
      and(
        eq(cardSearchTagSyncStates.userId, userId),
        eq(cardSearchTagSyncStates.pending, true)
      )
    )
    .limit(1)
    .get() !== undefined;

const tagRowsOf = (userId: string, tag: string) =>
  and(eq(cardSearchTags.userId, userId), eq(cardSearchTags.tag, tag));

const hasTagRow = (ctx: WriteContext, userId: string, tag: string) =>
  ctx.vault
    .select({ id: cardSearchTags.id })
    .from(cardSearchTags)
    .where(tagRowsOf(userId, tag))
    .limit(1)
    .get() !== undefined;

const runningOperation = (
  ctx: WriteContext,
  userId: string
): OperationDoc | null =>
  ctx.docs.decode<OperationDoc>(
    tagOperations,
    ctx.docs
      .select(tagOperations)
      .where(
        and(
          eq(tagOperations.userId, userId),
          eq(tagOperations.status, "running")
        )
      )
      .orderBy(asc(tagOperations.creationTime))
      .limit(1)
      .values()
  )[0] ?? null;

/**
 * `rewriteFolderTagRules`: points folders at the tag's new name, as a
 * folder rename does. A deleted tag leaves the auto-tags; a search naming it
 * is kept, since dropping the qualifier would widen what it matches.
 */
const rewriteFolderTagRules = (
  ctx: WriteContext,
  rewrite: TagRewrite,
  now: number
) => {
  for (const folder of readLiveFolders(ctx)) {
    const patch: Partial<FolderDoc> = {};
    const autoTags = rewriteTagList(folder.autoTags, rewrite);
    if (autoTags) {
      patch.autoTags = autoTags.length > 0 ? autoTags : undefined;
      if (!patch.autoTags && folder.autoFileQuery === undefined) {
        patch.hasRules = undefined;
      }
    }
    if (rewrite.kind !== "delete") {
      if (folder.kind === "smart" && folder.query !== undefined) {
        const query = renameTagInSearchQuery(
          folder.query,
          rewrite.from,
          rewrite.to
        );
        if (query !== folder.query) {
          patch.query = query;
        }
      }
      if (folder.autoFileQuery !== undefined) {
        const query = renameTagInSearchQuery(
          folder.autoFileQuery,
          rewrite.from,
          rewrite.to
        );
        if (query !== folder.autoFileQuery) {
          patch.autoFileQuery = query;
        }
      }
    }
    if (Object.keys(patch).length > 0) {
      ctx.docs.patch(folders, folder._id, { ...patch, updatedAt: now });
    }
  }
};

/** `startTagOperationForUser`: the operation's row, and its first batch. */
export const startTagOperation = (
  ctx: WriteContext,
  args: StartTagOperationArgs
): TagOperationSummary => {
  const userId = ctx.teakUserId;
  const fromError = explainInvalidTagSource(args.from);
  if (fromError) {
    throw refuse("INVALID_INPUT", fromError);
  }
  const from = tagKey(args.from);
  let to: string | undefined;
  if (args.kind !== "delete") {
    const toError = explainInvalidTagName(args.to ?? "");
    if (toError) {
      throw refuse("INVALID_INPUT", toError);
    }
    to = (args.to ?? "").trim();
    if (args.kind === "merge" && tagKey(to) === from) {
      throw refuse("INVALID_INPUT", TAG_ERROR_MESSAGES.SAME_TAG);
    }
  }

  if (ctx.account.deleting) {
    throw refuse("CONFLICT", "This account is being deleted");
  }

  const now = ctx.now;
  const running = runningOperation(ctx, userId);
  if (running) {
    if (running.updatedAt + TAG_OPERATION_STALL_MS > now) {
      throw refuse(
        "TAG_OPERATION_RUNNING",
        TAG_ERROR_MESSAGES.OPERATION_RUNNING
      );
    }
    ctx.docs.patch(tagOperations, running._id, {
      status: "failed",
      error: "Stopped before it finished",
      updatedAt: now,
      completedAt: now,
    });
  }

  if (!hasTagRow(ctx, userId, from)) {
    throw refuse("NOT_FOUND", TAG_ERROR_MESSAGES.NOT_FOUND);
  }
  if (
    args.kind === "rename" &&
    to !== undefined &&
    tagKey(to) !== from &&
    hasTagRow(ctx, userId, tagKey(to))
  ) {
    throw refuse("TAG_EXISTS", tagExistsMessage(to));
  }

  const total = ctx.vault
    .select({ id: cardSearchTags.id })
    .from(cardSearchTags)
    .where(tagRowsOf(userId, from))
    .limit(TAG_OPERATION_COUNT_LIMIT)
    .all().length;

  const operationId = ctx.docs.insert(tagOperations, {
    userId,
    kind: args.kind,
    from,
    ...(to === undefined ? {} : { to }),
    status: "running",
    total,
    processed: 0,
    changed: 0,
    createdAt: now,
    updatedAt: now,
  });
  ctx.schedule(() => runTagOperationBatch(ctx, operationId));
  rewriteFolderTagRules(
    ctx,
    to === undefined
      ? { kind: "delete", from }
      : { kind: args.kind as "rename" | "merge", from, to },
    now
  );
  const operation = getTagOperation(ctx, operationId);
  if (!operation) {
    throw new Error("Failed to start the tag operation");
  }
  return operation;
};

// A page of the tag's rows in the order of Convex's
// `by_user_tag_deleted_saved` index (undefined `isDeleted` first, then
// `cardSavedAt`, then creation). The cursor is the last row's place in that
// order, so rows that leave the tag as their cards change don't shift it.
const rowOrder = sql`(ifnull(${cardSearchTags.isDeleted}, -1), ${cardSearchTags.cardSavedAt}, ${cardSearchTags.creationTime})`;

type Position = [number, number, number];

const positionOf = (row: TagDoc): Position => [
  row.isDeleted === undefined ? -1 : Number(row.isDeleted),
  row.cardSavedAt,
  row._creationTime,
];

const parseCursor = (cursor: string | undefined): Position | null => {
  if (cursor === undefined) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(cursor);
    return Array.isArray(parsed) &&
      parsed.length === 3 &&
      parsed.every((value) => typeof value === "number")
      ? (parsed as Position)
      : null;
  } catch {
    // A cursor from another backend: the pass starts over, which only
    // reads rows the operation already changed again.
    return null;
  }
};

const tagRowsPage = (
  ctx: WriteContext,
  operation: OperationDoc
): { continueCursor?: string; isDone: boolean; page: TagDoc[] } => {
  const after = parseCursor(operation.cursor);
  const rows = ctx.docs.decode<TagDoc>(
    cardSearchTags,
    ctx.docs
      .select(cardSearchTags)
      .where(
        and(
          tagRowsOf(operation.userId, operation.from),
          after
            ? sql`${rowOrder} > (${after[0]}, ${after[1]}, ${after[2]})`
            : undefined
        )
      )
      .orderBy(
        sql`ifnull(${cardSearchTags.isDeleted}, -1)`,
        asc(cardSearchTags.cardSavedAt),
        asc(cardSearchTags.creationTime)
      )
      .limit(TAG_OPERATION_BATCH_SIZE + 1)
      .values()
  );
  const page = rows.slice(0, TAG_OPERATION_BATCH_SIZE);
  const last = page.at(-1);
  return {
    page,
    isDone: rows.length <= TAG_OPERATION_BATCH_SIZE,
    continueCursor: last ? JSON.stringify(positionOf(last)) : undefined,
  };
};

/** `runTagOperationBatchHandler`: one batch of an operation's pass. */
export const runTagOperationBatch = (
  ctx: WriteContext,
  operationId: string
): { done: boolean } => {
  const operation = ctx.docs.get<OperationDoc>(tagOperations, operationId);
  if (operation?.status !== "running") {
    return { done: true };
  }
  if (ctx.account.deleting) {
    return { done: true };
  }
  const page = tagRowsPage(ctx, operation);

  const rewrite: TagRewrite =
    operation.kind === "delete" || operation.to === undefined
      ? { kind: "delete", from: operation.from }
      : { kind: operation.kind, from: operation.from, to: operation.to };
  const toKey = operation.to === undefined ? undefined : tagKey(operation.to);
  const hasTag = (list: readonly string[] | undefined, key: string) =>
    list?.some((tag) => tagKey(tag) === key) ?? false;
  // A card whose other list already has the target loses the tag here
  // instead, so it never has the target twice.
  const rewriteFor = (
    own: readonly string[] | undefined,
    other: readonly string[] | undefined
  ): TagRewrite =>
    toKey !== undefined &&
    toKey !== operation.from &&
    !hasTag(own, toKey) &&
    hasTag(other, toKey)
      ? { kind: "delete", from: operation.from }
      : rewrite;
  const now = ctx.now;
  let changed = 0;
  for (const row of page.page) {
    const card = ctx.docs.get<CardDoc>(cards, row.cardId);
    if (!card || card.userId !== operation.userId) {
      continue;
    }
    const tags = rewriteTagList(card.tags, rewriteFor(card.tags, card.aiTags));
    const aiTags = rewriteTagList(
      card.aiTags,
      rewriteFor(card.aiTags, card.tags)
    );
    if (!(tags || aiTags)) {
      continue;
    }
    patchCard(ctx, card._id, {
      ...(tags ? { tags: tags.length > 0 ? tags : undefined } : {}),
      ...(aiTags ? { aiTags: aiTags.length > 0 ? aiTags : undefined } : {}),
      updatedAt: now,
    });
    changed += 1;
  }

  const passChanged = (operation.passChanged ?? 0) + changed;
  const progress = {
    processed:
      (operation.pass ?? 1) === 1
        ? operation.processed + page.page.length
        : operation.processed,
    changed: operation.changed + changed,
    updatedAt: now,
  };
  const patch = (fields: Fields) =>
    ctx.docs.patch(tagOperations, operationId, { ...progress, ...fields });
  const nextPassLater = () =>
    ctx.later(TAG_OPERATION_PASS_DELAY_MS, TAG_OPERATION_BATCH_TASK, {
      operationId,
    });

  if (page.isDone) {
    const pass = operation.pass ?? 1;
    const syncWaits = operation.syncWaits ?? 0;
    if (passChanged === 0 || pass >= TAG_OPERATION_MAX_PASSES) {
      if (
        syncWaits < TAG_OPERATION_MAX_SYNC_WAITS &&
        hasPendingTagSync(ctx, operation.userId)
      ) {
        patch({
          cursor: undefined,
          pass: pass + 1,
          passChanged: 0,
          syncWaits: syncWaits + 1,
        });
        nextPassLater();
        return { done: false };
      }
      patch({ status: "completed", cursor: undefined, completedAt: now });
      return { done: true };
    }
    patch({ cursor: undefined, pass: pass + 1, passChanged: 0 });
    nextPassLater();
    return { done: false };
  }
  patch({ cursor: page.continueCursor, passChanged });
  ctx.schedule(() => runTagOperationBatch(ctx, operationId));
  return { done: false };
};

/**
 * `requestTagSummary`: asks for a person's first tag summary; one that
 * exists keeps itself fresh. Convex rebuilds it at once (a refresh due now);
 * the vault rebuilds it before this write commits.
 */
export const requestTagSummary = (ctx: WriteContext): null => {
  const existing = ctx.vault
    .select({ id: userTagSummaries.id })
    .from(userTagSummaries)
    .where(eq(userTagSummaries.userId, ctx.teakUserId))
    .limit(1)
    .get();
  if (!existing) {
    markTagSummaryDirty(ctx);
  }
  return null;
};
