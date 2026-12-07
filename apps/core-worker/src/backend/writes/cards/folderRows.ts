import { MAX_FOLDERS_PER_CARD } from "@teak/shared/folders";
import type { Doc } from "@teak/shared/model";
import { and, asc, count, eq, isNull } from "drizzle-orm";
import { folderCardCounts, folderCards, folders } from "../../vault/schema";
import type { WriteContext } from "../context";

// A card's folder rows and each folder's card count (`folder/folderRows.ts`).
// `folderCards` is one row per folder a card is in, with the card fields a
// folder's list filters by; `folderCardCounts` holds each folder's count of
// cards out of Archive and Trash, one row per folder.

type CardDoc = Doc<"cards">;
type FolderCardDoc = Doc<"folderCards">;

/** A folder's cards out of Archive and Trash, counted from its rows. */
const countFolderCards = (ctx: WriteContext, folderId: string): number =>
  ctx.vault
    .select({ n: count() })
    .from(folderCards)
    .where(
      and(
        eq(folderCards.folderId, folderId),
        isNull(folderCards.isDeleted),
        isNull(folderCards.isArchived)
      )
    )
    .get()?.n ?? 0;

/**
 * Moves the folder's count by `delta`, after its rows changed. A folder
 * without a count row yet gets one, counted from its rows.
 */
const addFolderCardCount = (
  ctx: WriteContext,
  folderId: string,
  delta: number
) => {
  const [row] = ctx.docs.decode<Doc<"folderCardCounts">>(
    folderCardCounts,
    ctx.docs
      .select(folderCardCounts)
      .where(eq(folderCardCounts.folderId, folderId))
      .limit(1)
      .values()
  );
  if (row) {
    ctx.docs.patch(folderCardCounts, row._id, { count: row.count + delta });
    return;
  }
  const folder = ctx.docs.get<Doc<"folders">>(folders, folderId);
  if (folder) {
    ctx.docs.insert(folderCardCounts, {
      folderId,
      userId: folder.userId,
      count: countFolderCards(ctx, folderId),
    });
  }
};

type FolderCardFields = Pick<
  FolderCardDoc,
  "isArchived" | "isDeleted" | "type" | "cardCreatedAt" | "cardSavedAt"
>;

const rowFieldsForCard = (card: CardDoc): FolderCardFields => ({
  isDeleted: card.isDeleted === true ? true : undefined,
  isArchived: card.isArchived === true ? true : undefined,
  type: card.type,
  cardCreatedAt: card.createdAt,
  cardSavedAt: card.savedAt,
});

const isActiveRow = (row: Pick<FolderCardFields, "isArchived" | "isDeleted">) =>
  row.isDeleted !== true && row.isArchived !== true;

const hasFolders = (card: Pick<CardDoc, "folderIds">) =>
  (card.folderIds?.length ?? 0) > 0;

export const cardFolderRowsMayChange = (
  previous: CardDoc | undefined,
  card: CardDoc
) => {
  if (!previous) {
    return hasFolders(card);
  }
  if (!(hasFolders(previous) || hasFolders(card))) {
    return false;
  }
  return (
    JSON.stringify(previous.folderIds ?? []) !==
      JSON.stringify(card.folderIds ?? []) ||
    (previous.isDeleted === true) !== (card.isDeleted === true) ||
    (previous.isArchived === true) !== (card.isArchived === true) ||
    previous.type !== card.type ||
    previous.createdAt !== card.createdAt ||
    previous.savedAt !== card.savedAt
  );
};

export const deletedCardMayHaveFolderRows = (previous: CardDoc | undefined) =>
  !previous || hasFolders(previous);

/** `syncCardFolderRows`: the card's folder rows and counts, as it is now. */
export const syncCardFolderRows = (
  ctx: WriteContext,
  cardId: string,
  card: CardDoc | null
) => {
  const existingRows = ctx.docs.decode<FolderCardDoc>(
    folderCards,
    ctx.docs
      .select(folderCards)
      .where(eq(folderCards.cardId, cardId))
      .orderBy(asc(folderCards.folderId), asc(folderCards.creationTime))
      .limit(MAX_FOLDERS_PER_CARD * 2)
      .values()
  );
  const wanted = new Set<string>(card ? (card.folderIds ?? []) : []);
  const countDeltas = new Map<string, number>();
  const adjust = (folderId: string, delta: number) => {
    if (delta !== 0) {
      countDeltas.set(folderId, (countDeltas.get(folderId) ?? 0) + delta);
    }
  };

  const seen = new Set<string>();
  for (const row of existingRows) {
    if (!(card && wanted.has(row.folderId)) || seen.has(row.folderId)) {
      ctx.docs.delete(folderCards, row._id);
      if (isActiveRow(row)) {
        adjust(row.folderId, -1);
      }
      continue;
    }
    seen.add(row.folderId);
    const fields = rowFieldsForCard(card);
    if (
      row.isDeleted !== fields.isDeleted ||
      row.isArchived !== fields.isArchived ||
      row.type !== fields.type ||
      row.cardCreatedAt !== fields.cardCreatedAt ||
      row.cardSavedAt !== fields.cardSavedAt
    ) {
      ctx.docs.patch(folderCards, row._id, fields);
      adjust(
        row.folderId,
        Number(isActiveRow(fields)) - Number(isActiveRow(row))
      );
    }
  }

  if (card) {
    const fields = rowFieldsForCard(card);
    for (const folderId of wanted) {
      if (seen.has(folderId)) {
        continue;
      }
      const folder = ctx.docs.get<Doc<"folders">>(folders, folderId);
      if (!folder || folder.userId !== card.userId) {
        continue;
      }
      ctx.docs.insert(folderCards, {
        folderId,
        cardId,
        userId: card.userId,
        ...fields,
        addedAt: ctx.now,
      });
      if (isActiveRow(fields)) {
        adjust(folderId, 1);
      }
    }
  }

  for (const [folderId, delta] of countDeltas) {
    if (delta !== 0) {
      addFolderCardCount(ctx, folderId, delta);
    }
  }
};
