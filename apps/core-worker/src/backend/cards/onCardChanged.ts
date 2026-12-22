import type { Doc } from "@teak/api/appApi/model";
import { MAX_HIGHLIGHTS_PER_CARD } from "@teak/shared/highlights/constants";
import {
  buildCardSearchText,
  CARD_SEARCH_TEXT_FIELDS,
  highlightSearchText,
} from "@teak/shared/search/searchText";
import { Effect } from "effect";
import { syncCardTagRows } from "../tags/tagRows";
import { cardSearchDocuments, cards } from "../vault/schema";
import { vaultRows } from "../vault/vaultSql";
import type { WriteContext } from "../writes/context";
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
import { readCardTranscript } from "./finish";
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

export const CARD_CHANGE_FIELDS: ReadonlySet<string> = new Set([
  ...CARD_SEARCH_TEXT_FIELDS,
  ...TAG_ROW_CARD_FIELDS,
  ...EMBEDDING_INPUT_FIELDS,
  "folderIds",
  "url",
  "sourceUrl",
  "aiTranscriptCharCount",
  "hasHighlights",
  "highlightCount",
]);

const searchRowOf = Effect.fnUntraced(function* (
  ctx: WriteContext,
  cardId: string
): Effect.fn.Return<SearchDoc | null> {
  const rows = yield* ctx.docs.all<SearchDoc>(
    cardSearchDocuments,
    ctx.docs.sql`WHERE card_id = ${cardId} ORDER BY creation_time LIMIT 2`
  );
  if (rows.length > 1) {
    return yield* Effect.die(
      new Error("unique() query returned more than one result")
    );
  }
  return rows[0] ?? null;
});

const highlightTextOf = Effect.fnUntraced(function* (
  ctx: WriteContext,
  card: CardDoc
) {
  return card.hasHighlights
    ? highlightSearchText(
        yield* vaultRows<{ note: string | null; quote: string }>(
          ctx.vault.sql<{
            note: string | null;
            quote: string;
          }>`SELECT note, quote FROM highlights WHERE card_id = ${card._id} ORDER BY created_at, creation_time LIMIT ${MAX_HIGHLIGHTS_PER_CARD * 2}`
        )
      )
    : undefined;
});

const cardGone = Effect.fnUntraced(function* (
  ctx: WriteContext,
  cardId: string,
  existing: SearchDoc | null,
  previousCard: CardDoc | undefined
) {
  if (existing) {
    yield* ctx.docs.delete(cardSearchDocuments, existing._id);
  }
  if (
    !previousCard ||
    previousCard.hasExtractedText ||
    previousCard.aiTranscriptCharCount !== undefined
  ) {
    yield* deleteCardTextRows(ctx, cardId);
  }
  if (!previousCard || previousCard.type === "link") {
    yield* deleteLinkedPdfRowsAsLink(ctx, cardId);
    yield* deleteLinkCheckRows(ctx, cardId);
  }
  if (!previousCard || previousCard.hasHighlights) {
    yield* deleteCardHighlightRows(ctx, cardId);
  }
  if (!previousCard || previousCard.type === "document") {
    yield* deleteLinkedPdfRowsAsDocument(ctx, cardId);
  }
  if (deletedCardMayHaveFolderRows(previousCard)) {
    yield* syncCardFolderRows(ctx, cardId, null);
  }
  yield* scheduleDeletedCardLinkCleanup(ctx, cardId);
  yield* syncCardTagRows(ctx, cardId, null);
  yield* tombstoneCardEmbedding(ctx, cardId);
});

export const onCardChanged = Effect.fnUntraced(function* (
  ctx: WriteContext,
  cardId: string,
  previousCard?: CardDoc
): Effect.fn.Return<void> {
  const card = yield* ctx.docs.get<CardDoc>(cards, cardId);
  const existing = yield* searchRowOf(ctx, cardId);
  if (ctx.account.deleting) {
    return;
  }

  if (!card) {
    yield* cardGone(ctx, cardId, existing, previousCard);
    return;
  }

  if (cardFolderRowsMayChange(previousCard, card)) {
    yield* syncCardFolderRows(ctx, cardId, card);
  }
  if (cardLinksMayChange(previousCard, card)) {
    yield* scheduleCardLinkSync(ctx, cardId);
  }

  const { isHidden, urlHost } = deriveCardFields(card);
  const value = {
    cardId,
    searchableText: buildCardSearchText(
      card,
      undefined,
      yield* readCardTranscript({ vault: ctx.vault }, card),
      yield* highlightTextOf(ctx, card)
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
      yield* ctx.docs.replace(cardSearchDocuments, existing._id, value);
    }
  } else {
    yield* ctx.docs.insert(cardSearchDocuments, value);
  }
  if (
    existing?.searchableText !== value.searchableText ||
    existing.type !== value.type ||
    (previousCard && embeddingInputsChanged(previousCard, card))
  ) {
    yield* markCardForEmbedding(ctx, cardId);
  }

  yield* syncCardTagRows(ctx, cardId, card);
});
