import { MAX_HIGHLIGHTS_PER_CARD } from "@teak/shared/highlights/constants";
import type { Doc } from "@teak/shared/model";
import {
  buildCardSearchText,
  CARD_SEARCH_TEXT_FIELDS,
  highlightSearchText,
} from "@teak/shared/search/searchText";
import { asc, eq } from "drizzle-orm";
import { readCardTranscript } from "../../reads/cards/finish";
import { cardSearchDocuments, cards, highlights } from "../../vault/schema";
import type { WriteContext } from "../context";
import { syncCardTagRows } from "../tags/tagRows";
import {
  deleteCardHighlightRows,
  deleteCardTextRows,
  deleteLinkCheckRows,
  deleteLinkedPdfRowsAsDocument,
  deleteLinkedPdfRowsAsLink,
  EMBEDDING_INPUT_FIELDS,
  embeddingInputsChanged,
  markCardForEmbedding,
  tombstoneCardEmbedding,
} from "./cardRows";
import { deriveCardFields } from "./derived";
import {
  cardFolderRowsMayChange,
  deletedCardMayHaveFolderRows,
  syncCardFolderRows,
} from "./folderRows";
import {
  cardLinksMayChange,
  scheduleCardLinkSync,
  scheduleDeletedCardLinkCleanup,
} from "./links";

// `card/onCardChanged.ts`: the hook every card write runs once the card has
// changed (or is gone). It keeps the card's search row (and its FTS5 index,
// through the table's triggers), tag rows, folder rows, card links and
// embedding ledger in step with it, in the same
// transaction. `previousCard` is the card before the write; with it the hook
// skips the work the write couldn't have changed.

type CardDoc = Doc<"cards">;
type SearchDoc = Doc<"cardSearchDocuments">;

/** The card fields a card's tag rows copy. */
const TAG_ROW_CARD_FIELDS = [
  "tags",
  "aiTags",
  "isDeleted",
  "type",
  "isFavorited",
  "isArchived",
  "createdAt",
  "savedAt",
] as const satisfies readonly (keyof CardDoc)[];

/** `CARD_CHANGE_FIELDS`: a write that changes none of these skips the hook. */
export const CARD_CHANGE_FIELDS: ReadonlySet<string> = new Set([
  ...CARD_SEARCH_TEXT_FIELDS,
  ...TAG_ROW_CARD_FIELDS,
  ...EMBEDDING_INPUT_FIELDS,
  "folderIds",
  "url",
  "sourceUrl",
  "aiTranscriptCharCount",
  // Highlight writes set these; a note edit runs the hook itself.
  "hasHighlights",
  "highlightCount",
]);

const searchRowOf = (ctx: WriteContext, cardId: string): SearchDoc | null => {
  const rows = ctx.docs.decode<SearchDoc>(
    cardSearchDocuments,
    ctx.docs
      .select(cardSearchDocuments)
      .where(eq(cardSearchDocuments.cardId, cardId))
      .orderBy(asc(cardSearchDocuments.creationTime))
      .limit(2)
      .values()
  );
  if (rows.length > 1) {
    throw new Error("unique() query returned more than one result");
  }
  return rows[0] ?? null;
};

/** The card's highlights as search text, in the order the reader made them. */
const highlightTextOf = (ctx: WriteContext, card: CardDoc) =>
  card.hasHighlights
    ? highlightSearchText(
        ctx.vault
          .select({ note: highlights.note, quote: highlights.quote })
          .from(highlights)
          .where(eq(highlights.cardId, card._id))
          .orderBy(asc(highlights.createdAt), asc(highlights.creationTime))
          .limit(MAX_HIGHLIGHTS_PER_CARD * 2)
          .all()
      )
    : undefined;

const cardGone = (
  ctx: WriteContext,
  cardId: string,
  existing: SearchDoc | null,
  previousCard: CardDoc | undefined
) => {
  if (existing) {
    ctx.docs.delete(cardSearchDocuments, existing._id);
  }
  if (
    !previousCard ||
    previousCard.hasExtractedText ||
    previousCard.aiTranscriptCharCount !== undefined
  ) {
    deleteCardTextRows(ctx, cardId);
  }
  if (!previousCard || previousCard.type === "link") {
    deleteLinkedPdfRowsAsLink(ctx, cardId);
    deleteLinkCheckRows(ctx, cardId);
  }
  if (!previousCard || previousCard.hasHighlights) {
    deleteCardHighlightRows(ctx, cardId);
  }
  if (!previousCard || previousCard.type === "document") {
    deleteLinkedPdfRowsAsDocument(ctx, cardId);
  }
  if (deletedCardMayHaveFolderRows(previousCard)) {
    syncCardFolderRows(ctx, cardId, null);
  }
  scheduleDeletedCardLinkCleanup(ctx, cardId);
  syncCardTagRows(ctx, cardId, null);
  tombstoneCardEmbedding(ctx, cardId);
};

export const onCardChanged = (
  ctx: WriteContext,
  cardId: string,
  previousCard?: CardDoc
): void => {
  const card = ctx.docs.get<CardDoc>(cards, cardId);
  const existing = searchRowOf(ctx, cardId);
  if (ctx.account.deleting) {
    return;
  }

  if (!card) {
    cardGone(ctx, cardId, existing, previousCard);
    return;
  }

  if (cardFolderRowsMayChange(previousCard, card)) {
    syncCardFolderRows(ctx, cardId, card);
  }
  if (cardLinksMayChange(previousCard, card)) {
    scheduleCardLinkSync(ctx, cardId);
  }

  const { isHidden, urlHost } = deriveCardFields(card);
  const value = {
    cardId,
    searchableText: buildCardSearchText(
      card,
      undefined,
      readCardTranscript({ vault: ctx.vault }, card),
      highlightTextOf(ctx, card)
    ),
    ocrText: card.aiOcrText,
    isDeleted: card.isDeleted,
    type: card.type,
    isFavorited: card.isFavorited,
    isArchived: card.isArchived === true ? (true as const) : undefined,
    isHidden,
    urlHost,
    sourceUpdatedAt: card.updatedAt,
    cardCreatedAt: card.createdAt,
    cardSavedAt: card.savedAt,
    cardCreationTime: card._creationTime,
  };
  if (existing) {
    if (
      existing.cardCreatedAt !== value.cardCreatedAt ||
      existing.cardSavedAt !== value.cardSavedAt ||
      existing.cardCreationTime !== value.cardCreationTime ||
      existing.searchableText !== value.searchableText ||
      existing.ocrText !== value.ocrText ||
      existing.isDeleted !== value.isDeleted ||
      existing.type !== value.type ||
      existing.isFavorited !== value.isFavorited ||
      existing.isArchived !== value.isArchived ||
      existing.isHidden !== value.isHidden ||
      existing.urlHost !== value.urlHost
    ) {
      ctx.docs.replace(cardSearchDocuments, existing._id, value);
    }
  } else {
    ctx.docs.insert(cardSearchDocuments, value);
  }
  if (
    existing?.searchableText !== value.searchableText ||
    existing.type !== value.type ||
    (previousCard && embeddingInputsChanged(previousCard, card))
  ) {
    markCardForEmbedding(ctx, cardId);
  }

  syncCardTagRows(ctx, cardId, card);
};
