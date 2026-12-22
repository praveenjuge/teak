import type { Doc } from "@teak/api/appApi/model";
import { renameTagInSearchQuery } from "@teak/shared/search/qualifiers";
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
  typedTagName,
} from "@teak/shared/tags";
import { Effect, Result } from "effect";
import { patchCard } from "../cards/cardWrites";
import { readLiveFolders } from "../folders/queries";
import type { ReadError } from "../reads/appApi";
import { cardSearchTags, cards, folders, tagOperations } from "../vault/schema";
import { vaultRow, vaultRows } from "../vault/vaultSql";
import { refuse, type WriteContext } from "../writes/context";
import type { Fields } from "../writes/store";
import { getTagOperation, type TagOperationSummary } from "./queries";

type CardDoc = Doc<"cards">;
type FolderDoc = Doc<"folders">;
type OperationDoc = Doc<"tagOperations">;
type TagDoc = Doc<"cardSearchTags">;

export const TAG_OPERATION_BATCH_SIZE = 25;
export const TAG_OPERATION_MAX_PASSES = 4;
export const TAG_OPERATION_PASS_DELAY_MS = 2000;

export const TAG_OPERATION_BATCH_TASK = "tags.runTagOperationBatch";

export interface StartTagOperationArgs {
  from: string;
  kind: TagOperationKind;
  to?: string;
}

const hasTagRow = Effect.fnUntraced(function* (ctx: WriteContext, tag: string) {
  const { sql } = ctx.vault;
  return (
    (yield* vaultRow(
      sql`SELECT id FROM card_search_tags WHERE tag = ${tag} LIMIT 1`
    )) !== undefined
  );
});

const runningOperation = (
  ctx: WriteContext
): Effect.Effect<OperationDoc | null> =>
  ctx.docs.first<OperationDoc>(
    tagOperations,
    ctx.docs.sql`WHERE status = 'running' ORDER BY creation_time LIMIT 1`
  );

/**
 * `rewriteFolderTagRules`: points folders at the tag's new name, as a
 * folder rename does. A deleted tag leaves the auto-tags; a search naming it
 * is kept, since dropping the qualifier would widen what it matches.
 */
const rewriteFolderTagRules = Effect.fnUntraced(function* (
  ctx: WriteContext,
  rewrite: TagRewrite,
  now: number
) {
  for (const folder of yield* readLiveFolders(ctx)) {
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
      yield* ctx.docs.patch(folders, folder._id, { ...patch, updatedAt: now });
    }
  }
});

export const startTagOperation = Effect.fnUntraced(function* (
  ctx: WriteContext,
  args: StartTagOperationArgs
): Effect.fn.Return<TagOperationSummary, ReadError> {
  const fromError = explainInvalidTagSource(args.from);
  if (fromError) {
    return yield* Effect.fail(refuse("INVALID_INPUT", fromError));
  }
  const from = tagKey(args.from);
  let to: string | undefined;
  if (args.kind !== "delete") {
    // Merging into a tag the library has keeps its name, `#` and all; a
    // new name loses its leading `#`s.
    const named = (args.to ?? "").trim();
    to =
      args.kind === "merge" && named && (yield* hasTagRow(ctx, tagKey(named)))
        ? named
        : typedTagName(named);
    const toError = explainInvalidTagName(to);
    if (toError) {
      return yield* Effect.fail(refuse("INVALID_INPUT", toError));
    }
    if (args.kind === "merge" && tagKey(to) === from) {
      return yield* Effect.fail(
        refuse("INVALID_INPUT", TAG_ERROR_MESSAGES.SAME_TAG)
      );
    }
  }

  if (ctx.account.deleting) {
    return yield* Effect.fail(
      refuse("CONFLICT", "This account is being deleted")
    );
  }

  const now = ctx.now;
  const running = yield* runningOperation(ctx);
  if (running) {
    if (running.updatedAt + TAG_OPERATION_STALL_MS > now) {
      return yield* Effect.fail(
        refuse("TAG_OPERATION_RUNNING", TAG_ERROR_MESSAGES.OPERATION_RUNNING)
      );
    }
    yield* ctx.docs.patch(tagOperations, running._id, {
      status: "failed",
      error: "Stopped before it finished",
      updatedAt: now,
      completedAt: now,
    });
  }

  if (!(yield* hasTagRow(ctx, from))) {
    return yield* Effect.fail(
      refuse("NOT_FOUND", TAG_ERROR_MESSAGES.NOT_FOUND)
    );
  }
  if (
    args.kind === "rename" &&
    to !== undefined &&
    tagKey(to) !== from &&
    (yield* hasTagRow(ctx, tagKey(to)))
  ) {
    return yield* Effect.fail(refuse("TAG_EXISTS", tagExistsMessage(to)));
  }

  const total = (yield* vaultRows(
    ctx.vault
      .sql`SELECT id FROM card_search_tags WHERE tag = ${from} LIMIT ${TAG_OPERATION_COUNT_LIMIT}`
  )).length;

  const operationId = yield* ctx.docs.insert(tagOperations, {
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
  yield* ctx.schedule(runTagOperationBatch(ctx, operationId));
  yield* rewriteFolderTagRules(
    ctx,
    to === undefined
      ? { kind: "delete", from }
      : { kind: args.kind as "rename" | "merge", from, to },
    now
  );
  const operation = yield* getTagOperation(ctx, operationId);
  if (!operation) {
    return yield* Effect.die(new Error("Failed to start the tag operation"));
  }
  return operation;
});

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
  return Result.try(() => {
    const parsed: unknown = JSON.parse(cursor);
    return Array.isArray(parsed) &&
      parsed.length === 3 &&
      parsed.every((value) => typeof value === "number")
      ? (parsed as Position)
      : null;
  }).pipe(Result.getOrNull);
};

const tagRowsPage = Effect.fnUntraced(function* (
  ctx: WriteContext,
  operation: OperationDoc
): Effect.fn.Return<{
  continueCursor?: string;
  isDone: boolean;
  page: TagDoc[];
}> {
  const after = parseCursor(operation.cursor);
  const { sql } = ctx.docs;
  const rows = yield* ctx.docs.all<TagDoc>(
    cardSearchTags,
    sql`WHERE tag = ${operation.from} ${
      after
        ? sql`AND (ifnull(is_deleted, -1), card_saved_at, creation_time) > (${after[0]}, ${after[1]}, ${after[2]})`
        : sql``
    } ORDER BY ifnull(is_deleted, -1), card_saved_at, creation_time LIMIT ${TAG_OPERATION_BATCH_SIZE + 1}`
  );
  const page = rows.slice(0, TAG_OPERATION_BATCH_SIZE);
  const last = page.at(-1);
  return {
    page,
    isDone: rows.length <= TAG_OPERATION_BATCH_SIZE,
    continueCursor: last ? JSON.stringify(positionOf(last)) : undefined,
  };
});

export const runTagOperationBatch = Effect.fnUntraced(function* (
  ctx: WriteContext,
  operationId: string
): Effect.fn.Return<{ done: boolean }> {
  const operation = yield* ctx.docs.get<OperationDoc>(
    tagOperations,
    operationId
  );
  if (operation?.status !== "running") {
    return { done: true };
  }
  if (ctx.account.deleting) {
    return { done: true };
  }
  const page = yield* tagRowsPage(ctx, operation);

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
    const card = yield* ctx.docs.get<CardDoc>(cards, row.cardId);
    if (!card) {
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
    yield* patchCard(ctx, card._id, {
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
    if (passChanged === 0 || pass >= TAG_OPERATION_MAX_PASSES) {
      yield* patch({
        status: "completed",
        cursor: undefined,
        completedAt: now,
      });
      return { done: true };
    }
    yield* patch({ cursor: undefined, pass: pass + 1, passChanged: 0 });
    yield* nextPassLater();
    return { done: false };
  }
  yield* patch({ cursor: page.continueCursor, passChanged });
  yield* ctx.schedule(runTagOperationBatch(ctx, operationId));
  return { done: false };
});

export const requestTagSummary = (_ctx: WriteContext): Effect.Effect<null> =>
  Effect.succeed(null);
