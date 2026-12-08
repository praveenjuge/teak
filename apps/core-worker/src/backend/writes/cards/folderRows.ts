import { MAX_FOLDERS_PER_CARD } from "@teak/shared/folders";
import type { Doc } from "@teak/shared/model";
import { asc, eq } from "drizzle-orm";
import { folderCards, folders } from "../../vault/schema";
import type { WriteContext } from "../context";

// A card's folder rows (`folder/folderRows.ts`): one `folderCards` row per
// folder a card is in, with the card fields a folder's list filters by and
// its count reads (`readFolderCardCount`).

type CardDoc = Doc<"cards">;
type FolderCardDoc = Doc<"folderCards">;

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

/** `syncCardFolderRows`: the card's folder rows, as it is now. */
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

  const seen = new Set<string>();
  for (const row of existingRows) {
    if (!(card && wanted.has(row.folderId)) || seen.has(row.folderId)) {
      ctx.docs.delete(folderCards, row._id);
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
    }
  }
};
