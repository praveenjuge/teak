import type { Doc } from "@teak/convex/_generated/dataModel";
import { TRASH_RETENTION_MS } from "@teak/convex/shared/constants";
import { asc, eq, lt } from "drizzle-orm";
import { countTrashedCards } from "../../reads/search/reads";
import {
  cards,
  cardTombstones,
  folderRuleApplications,
  folderRuleRunChanges,
} from "../../vault/schema";
import { convexError, refuse, type WriteContext } from "../context";
import { queueObjectDeletion } from "../outbox";
import { spendLimit } from "../rateLimits";
import { onCardChanged } from "./onCardChanged";
import {
  ensureCardUsageShardsForRemoval,
  recordActiveCardRemoved,
} from "./usage";

// `card/deleteCard.ts` and `card/emptyTrash.ts`: deleting a card for good,
// with everything kept for it, and emptying Trash.

type CardDoc = Doc<"cards">;

const CARD_TOMBSTONE_RETENTION_MS = 3 * TRASH_RETENTION_MS;
const PRUNE_ON_WRITE_LIMIT = 5;
const FOLDER_RULE_CLEANUP_BATCH_SIZE = 100;
const EMPTY_TRASH_PAGE_SIZE = 25;

export const EMPTY_TRASH_RATE_LIMITED_MESSAGE =
  "Trash was emptied a few times just now. Try again in a minute.";

/** `recordCardTombstone`: the API's changes feed reports the deletion. */
const recordCardTombstone = (ctx: WriteContext, cardId: string) => {
  ctx.docs.insert(cardTombstones, {
    cardId,
    deletedAt: ctx.now,
    userId: ctx.teakUserId,
  });
  const expired = ctx.docs.decode<Doc<"cardTombstones">>(
    cardTombstones,
    ctx.docs
      .select(cardTombstones)
      .where(
        lt(cardTombstones.deletedAt, ctx.now - CARD_TOMBSTONE_RETENTION_MS)
      )
      .orderBy(asc(cardTombstones.deletedAt), asc(cardTombstones.creationTime))
      .limit(PRUNE_ON_WRITE_LIMIT)
      .values()
  );
  for (const row of expired) {
    ctx.docs.delete(cardTombstones, row._id);
  }
};

/** `deleteCardFolderRuleRows`: what folder rules recorded about the card. */
const deleteCardFolderRuleRows = (ctx: WriteContext, cardId: string) => {
  const applications = ctx.docs.decode<Doc<"folderRuleApplications">>(
    folderRuleApplications,
    ctx.docs
      .select(folderRuleApplications)
      .where(eq(folderRuleApplications.cardId, cardId))
      .orderBy(
        asc(folderRuleApplications.folderId),
        asc(folderRuleApplications.creationTime)
      )
      .limit(FOLDER_RULE_CLEANUP_BATCH_SIZE + 1)
      .values()
  );
  for (const row of applications.slice(0, FOLDER_RULE_CLEANUP_BATCH_SIZE)) {
    ctx.docs.delete(folderRuleApplications, row._id);
  }
  const changes = ctx.docs.decode<Doc<"folderRuleRunChanges">>(
    folderRuleRunChanges,
    ctx.docs
      .select(folderRuleRunChanges)
      .where(eq(folderRuleRunChanges.cardId, cardId))
      .orderBy(asc(folderRuleRunChanges.creationTime))
      .limit(FOLDER_RULE_CLEANUP_BATCH_SIZE + 1)
      .values()
  );
  for (const row of changes.slice(0, FOLDER_RULE_CLEANUP_BATCH_SIZE)) {
    ctx.docs.delete(folderRuleRunChanges, row._id);
  }
  if (
    applications.length > FOLDER_RULE_CLEANUP_BATCH_SIZE ||
    changes.length > FOLDER_RULE_CLEANUP_BATCH_SIZE
  ) {
    ctx.schedule(() => deleteCardFolderRuleRows(ctx, cardId));
  }
};

/** `cardStorageObjectKeys`: every stored object the card owns. */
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

/**
 * `deleteCardForever`: the card, its rule rows, its derived rows (through
 * the hook) and its stored objects go; a tombstone stays for API sync.
 */
const deleteCardForever = (ctx: WriteContext, card: CardDoc) => {
  ctx.docs.delete(cards, card._id);
  deleteCardFolderRuleRows(ctx, card._id);
  recordCardTombstone(ctx, card._id);
  onCardChanged(ctx, card._id, card.userId, card);
  queueObjectDeletion(ctx, cardStorageObjectKeys(card));
};

/** `permanentDeleteCardForUserHandler`. */
export const permanentDeleteCard = (
  ctx: WriteContext,
  cardId: string,
  options: { requireTrashed?: boolean } = {}
) => {
  const card = ctx.docs.get<CardDoc>(cards, cardId);
  if (!card) {
    throw refuse("NOT_FOUND", "Card not found");
  }
  if (card.userId !== ctx.teakUserId) {
    throw refuse("FORBIDDEN", "Not authorized to permanently delete this card");
  }
  if (options.requireTrashed && !card.isDeleted) {
    throw refuse(
      "NOT_IN_TRASH",
      "Move the card to Trash before deleting it permanently"
    );
  }
  if (!card.isDeleted) {
    ensureCardUsageShardsForRemoval(ctx);
  }
  deleteCardForever(ctx, card);
  if (!card.isDeleted) {
    recordActiveCardRemoved(ctx, cardId);
  }
};

/**
 * `emptyTrash`: deletes every card in Trash for good. Convex lists Trash a
 * page at a time and deletes each card in a mutation of its own; here the
 * pages are follow-ups of this write. A card trashed after it started stays.
 */
export const emptyTrash = (ctx: WriteContext) => {
  const limited = spendLimit(ctx, "emptyTrash", { key: ctx.teakUserId });
  if (!limited.ok) {
    throw convexError({
      code: "RATE_LIMITED",
      message: EMPTY_TRASH_RATE_LIMITED_MESSAGE,
      retryAt: ctx.now + limited.retryAfter,
    });
  }
  const trash = countTrashedCards(ctx);
  if (trash.count > 0) {
    const startedAt = ctx.now;
    const trashed = ctx.vault
      .select({ id: cards.id, deletedAt: cards.deletedAt })
      .from(cards)
      .where(eq(cards.isDeleted, true))
      .orderBy(asc(cards.savedAt), asc(cards.creationTime))
      .all()
      .filter((card) => (card.deletedAt ?? 0) <= startedAt);
    const deletePage = (offset: number) => {
      for (const { id } of trashed.slice(
        offset,
        offset + EMPTY_TRASH_PAGE_SIZE
      )) {
        const card = ctx.docs.get<CardDoc>(cards, id);
        if (card?.isDeleted === true && (card.deletedAt ?? 0) <= startedAt) {
          permanentDeleteCard(ctx, id, { requireTrashed: true });
        }
      }
      if (offset + EMPTY_TRASH_PAGE_SIZE < trashed.length) {
        ctx.schedule(() => deletePage(offset + EMPTY_TRASH_PAGE_SIZE));
      }
    };
    ctx.schedule(() => deletePage(0));
  }
  return trash;
};
