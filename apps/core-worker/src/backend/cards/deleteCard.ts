import type { Doc } from "@teak/api/appApi/model";
import { TRASH_RETENTION_MS } from "@teak/shared/constants";
import { Effect } from "effect";
import type { ReadError } from "../reads/appApi";
import { countTrashedCards } from "../search/reads";
import {
  cards,
  cardTombstones,
  folderRuleApplications,
  folderRuleRunChanges,
} from "../vault/schema";
import { vaultRows } from "../vault/vaultSql";
import { appError, refuse, type WriteContext } from "../writes/context";
import { queueObjectDeletion } from "../writes/outbox";
import { spendLimit } from "../writes/rateLimits";
import { onCardChanged } from "./onCardChanged";

type CardDoc = Doc<"cards">;

const CARD_TOMBSTONE_RETENTION_MS = 3 * TRASH_RETENTION_MS;
const PRUNE_ON_WRITE_LIMIT = 5;
const FOLDER_RULE_CLEANUP_BATCH_SIZE = 100;
const EMPTY_TRASH_PAGE_SIZE = 25;

export const EMPTY_TRASH_RATE_LIMITED_MESSAGE =
  "Trash was emptied a few times just now. Try again in a minute.";

const recordCardTombstone = Effect.fnUntraced(function* (
  ctx: WriteContext,
  cardId: string
) {
  yield* ctx.docs.insert(cardTombstones, {
    cardId,
    deletedAt: ctx.now,
  });
  const expired = yield* ctx.docs.all<Doc<"cardTombstones">>(
    cardTombstones,
    ctx.docs
      .sql`WHERE deleted_at < ${ctx.now - CARD_TOMBSTONE_RETENTION_MS} ORDER BY deleted_at, creation_time LIMIT ${PRUNE_ON_WRITE_LIMIT}`
  );
  for (const row of expired) {
    yield* ctx.docs.delete(cardTombstones, row._id);
  }
});

const deleteCardFolderRuleRows = Effect.fnUntraced(function* (
  ctx: WriteContext,
  cardId: string
): Effect.fn.Return<void> {
  const applications = yield* ctx.docs.all<Doc<"folderRuleApplications">>(
    folderRuleApplications,
    ctx.docs
      .sql`WHERE card_id = ${cardId} ORDER BY folder_id, creation_time LIMIT ${FOLDER_RULE_CLEANUP_BATCH_SIZE + 1}`
  );
  for (const row of applications.slice(0, FOLDER_RULE_CLEANUP_BATCH_SIZE)) {
    yield* ctx.docs.delete(folderRuleApplications, row._id);
  }
  const changes = yield* ctx.docs.all<Doc<"folderRuleRunChanges">>(
    folderRuleRunChanges,
    ctx.docs
      .sql`WHERE card_id = ${cardId} ORDER BY creation_time LIMIT ${FOLDER_RULE_CLEANUP_BATCH_SIZE + 1}`
  );
  for (const row of changes.slice(0, FOLDER_RULE_CLEANUP_BATCH_SIZE)) {
    yield* ctx.docs.delete(folderRuleRunChanges, row._id);
  }
  if (
    applications.length > FOLDER_RULE_CLEANUP_BATCH_SIZE ||
    changes.length > FOLDER_RULE_CLEANUP_BATCH_SIZE
  ) {
    yield* ctx.schedule(deleteCardFolderRuleRows(ctx, cardId));
  }
});

export const cardStorageObjectKeys = (card: CardDoc): string[] => {
  const metadata = card.metadata as
    | {
        linkCategory?: { rawStorageKey?: string };
        linkPreview?: {
          imageStorageKey?: string;
          media?: { posterStorageKey?: string; storageKey?: string }[];
          rawStorageKey?: string;
          screenshotStorageKey?: string;
        };
      }
    | undefined;
  const linkPreview = metadata?.linkPreview;
  const article = card.article as
    | { imageKeys?: string[]; textKey?: string }
    | undefined;
  const thumbnailOverride = card.thumbnailOverride as
    | { storageKey?: string }
    | undefined;
  const previous = card.previousThumbnailOverride as
    | { override?: { storageKey?: string } | null }
    | undefined;
  return [
    card.fileKey,
    card.thumbnailKey,
    card.scrubKey,
    card.previewKey,
    card.documentTextKey,
    ...(card.workflowArtifactKeys ?? []),
    linkPreview?.rawStorageKey,
    metadata?.linkCategory?.rawStorageKey,
    linkPreview?.imageStorageKey,
    linkPreview?.screenshotStorageKey,
    ...(linkPreview?.media ?? []).flatMap((item) => [
      item.storageKey,
      item.posterStorageKey,
    ]),
    thumbnailOverride?.storageKey,
    previous?.override?.storageKey,
    card.pageArchive?.storageKey,
    card.pendingPageSnapshotKey,
    article?.textKey,
    ...(article?.imageKeys ?? []),
  ].filter((key, index, keys): key is string =>
    Boolean(key && keys.indexOf(key) === index)
  );
};

const deleteCardForever = Effect.fnUntraced(function* (
  ctx: WriteContext,
  card: CardDoc
) {
  yield* ctx.docs.delete(cards, card._id);
  yield* deleteCardFolderRuleRows(ctx, card._id);
  yield* recordCardTombstone(ctx, card._id);
  yield* onCardChanged(ctx, card._id, card);
  yield* queueObjectDeletion(ctx, cardStorageObjectKeys(card));
});

export const permanentDeleteCard = Effect.fnUntraced(function* (
  ctx: WriteContext,
  cardId: string,
  options: { requireTrashed?: boolean } = {}
) {
  const card = yield* ctx.docs.get<CardDoc>(cards, cardId);
  if (!card) {
    return yield* Effect.fail(refuse("NOT_FOUND", "Card not found"));
  }
  if (options.requireTrashed && !card.isDeleted) {
    return yield* Effect.fail(
      refuse(
        "NOT_IN_TRASH",
        "Move the card to Trash before deleting it permanently"
      )
    );
  }
  yield* deleteCardForever(ctx, card);
});

export const emptyTrash = Effect.fnUntraced(function* (ctx: WriteContext) {
  const limited = yield* spendLimit(ctx, "emptyTrash", { key: ctx.teakUserId });
  if (!limited.ok) {
    return yield* Effect.fail(
      appError({
        code: "RATE_LIMITED",
        message: EMPTY_TRASH_RATE_LIMITED_MESSAGE,
        retryAt: ctx.now + limited.retryAfter,
      })
    );
  }
  const trash = yield* countTrashedCards(ctx);
  if (trash.count > 0) {
    const startedAt = ctx.now;
    const trashed = (yield* vaultRows<{ id: string; deletedAt: number | null }>(
      ctx.vault.sql<{
        id: string;
        deletedAt: number | null;
      }>`SELECT id, deleted_at AS "deletedAt" FROM cards WHERE is_deleted = 1 ORDER BY saved_at, creation_time`
    )).filter((card) => (card.deletedAt ?? 0) <= startedAt);
    const deletePage = Effect.fnUntraced(function* (
      offset: number
    ): Effect.fn.Return<void, ReadError> {
      for (const { id } of trashed.slice(
        offset,
        offset + EMPTY_TRASH_PAGE_SIZE
      )) {
        const card = yield* ctx.docs.get<CardDoc>(cards, id);
        if (card?.isDeleted === true && (card.deletedAt ?? 0) <= startedAt) {
          yield* permanentDeleteCard(ctx, id, { requireTrashed: true });
        }
      }
      if (offset + EMPTY_TRASH_PAGE_SIZE < trashed.length) {
        yield* ctx.schedule(deletePage(offset + EMPTY_TRASH_PAGE_SIZE));
      }
    });
    yield* ctx.schedule(deletePage(0));
  }
  return trash;
});
