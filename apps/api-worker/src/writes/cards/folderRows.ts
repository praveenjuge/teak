import type { Doc } from "@teak/convex/_generated/dataModel";
import { MAX_FOLDERS_PER_CARD } from "@teak/convex/shared/folders";
import { and, asc, eq } from "drizzle-orm";
import { folderCardCounts, folderCards, folders } from "../../vault/schema";
import type { WriteContext } from "../context";

// A card's folder rows and each folder's card count (`folder/folderRows.ts`).
// `folderCards` is one row per folder a card is in, with the card fields a
// folder's list filters by; a folder's active count is spread over
// `folderCardCounts` shards (0 is the base, 1 to 4 take card writes).

type CardDoc = Doc<"cards">;
type FolderCardDoc = Doc<"folderCards">;

const FOLDER_CARD_COUNT_SHARDS = 4;

const cardCountShard = (cardId: string) => {
  let hash = 0;
  for (const character of cardId) {
    hash = (hash * 31 + character.charCodeAt(0)) % 2_147_483_647;
  }
  return 1 + (hash % FOLDER_CARD_COUNT_SHARDS);
};

const addFolderCardCount = (
  ctx: WriteContext,
  folderId: string,
  cardId: string,
  delta: number
) => {
  const shard = cardCountShard(cardId);
  const rows = ctx.docs.decode<Doc<"folderCardCounts">>(
    folderCardCounts,
    ctx.docs
      .select(folderCardCounts)
      .where(
        and(
          eq(folderCardCounts.folderId, folderId),
          eq(folderCardCounts.shard, shard)
        )
      )
      .orderBy(asc(folderCardCounts.creationTime))
      .limit(2)
      .values()
  );
  if (rows.length > 1) {
    throw new Error("unique() query returned more than one result");
  }
  const [row] = rows;
  if (row) {
    ctx.docs.patch(folderCardCounts, row._id, { count: row.count + delta });
    return;
  }
  const folder = ctx.docs.get<Doc<"folders">>(folders, folderId);
  if (folder) {
    ctx.docs.insert(folderCardCounts, {
      folderId,
      userId: folder.userId,
      shard,
      count: delta,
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
      addFolderCardCount(ctx, folderId, cardId, delta);
    }
  }
};
