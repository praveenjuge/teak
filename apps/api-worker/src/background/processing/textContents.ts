import type { Doc } from "@teak/convex/_generated/dataModel";
import { SEARCH_PREFIX_MAX_BYTES } from "@teak/convex/shared/documentText";
import {
  codePointLength,
  truncateCodePoints,
} from "@teak/convex/shared/utils/codePoints";
import { asc, eq } from "drizzle-orm";
import { cardTextContents } from "../../vault/schema";
import type { WriteContext } from "../../writes/context";

// A card's stored text rows (`card/textContents.ts`): a document's or an
// article's searchable text, and a transcript split into parts. Rows read in
// `by_cardId` order, as Convex reads them.

type CardDoc = Doc<"cards">;
export type TextRow = Doc<"cardTextContents">;
type NewTextRow = Omit<TextRow, "_id" | "_creationTime">;

// A transcript is at most FILES_TRANSCRIPT_MAX_BYTES (512 KB), so 16 parts;
// 32 is the old 1 MB card.
const MAX_TRANSCRIPT_PARTS = 32;
const MAX_TEXT_ROWS_PER_CARD = MAX_TRANSCRIPT_PARTS + 1;
const TRANSCRIPT_PREVIEW_CHARS = 280;

const utf8Length = (codePoint: number): number => {
  if (codePoint < 0x80) {
    return 1;
  }
  if (codePoint < 0x8_00) {
    return 2;
  }
  return codePoint < 0x1_00_00 ? 3 : 4;
};

/** `splitTextByBytes`: parts of at most `maxBytes` of UTF-8 each. */
const splitTextByBytes = (
  text: string,
  maxBytes = SEARCH_PREFIX_MAX_BYTES
): string[] => {
  const parts: string[] = [];
  let start = 0;
  let index = 0;
  let bytes = 0;
  for (const character of text) {
    const size = utf8Length(character.codePointAt(0) ?? 0);
    if (bytes + size > maxBytes) {
      parts.push(text.slice(start, index));
      start = index;
      bytes = 0;
    }
    bytes += size;
    index += character.length;
  }
  if (start < text.length) {
    parts.push(text.slice(start));
  }
  return parts;
};

const transcriptPreview = (text: string): string =>
  truncateCodePoints(text.trim(), TRANSCRIPT_PREVIEW_CHARS);

const cardTextRows = (ctx: WriteContext, cardId: string): TextRow[] =>
  ctx.docs.decode<TextRow>(
    cardTextContents,
    ctx.docs
      .select(cardTextContents)
      .where(eq(cardTextContents.cardId, cardId))
      .orderBy(asc(cardTextContents.creationTime), asc(cardTextContents.id))
      .limit(MAX_TEXT_ROWS_PER_CARD)
      .values()
  );

/** `getDocumentTextRow` / `getArticleTextRow`. */
export const textRowOf = (
  ctx: WriteContext,
  cardId: string,
  kind: "article" | "document"
): TextRow | null =>
  cardTextRows(ctx, cardId).find((row) => row.kind === kind) ?? null;

/**
 * A document's or an article's text row: inserted, or replaced when what it
 * holds changed.
 */
export const writeTextRow = (
  ctx: WriteContext,
  existing: TextRow | null,
  row: NewTextRow
): void => {
  if (!existing) {
    ctx.docs.insert(cardTextContents, row);
    return;
  }
  if (
    existing.sourceKey !== row.sourceKey ||
    existing.text !== row.text ||
    existing.charCount !== row.charCount ||
    existing.truncated !== row.truncated
  ) {
    ctx.docs.replace(cardTextContents, existing._id, row);
  }
};

/** `deleteCardTranscriptRows`. */
const deleteTranscriptRows = (
  ctx: WriteContext,
  card: Pick<CardDoc, "_id" | "aiTranscriptCharCount">
) => {
  if (card.aiTranscriptCharCount === undefined) {
    return;
  }
  for (const row of cardTextRows(ctx, card._id)) {
    if (row.kind === "transcript") {
      ctx.docs.delete(cardTextContents, row._id);
    }
  }
};

export const CLEARED_TRANSCRIPT = {
  aiTranscriptCharCount: undefined,
  aiTranscriptPreview: undefined,
} as const;

/** `clearCardTranscript`: the transcript's rows go; the fields to patch. */
export const clearCardTranscript = (
  ctx: WriteContext,
  card: Pick<CardDoc, "_id" | "aiTranscriptCharCount">
): typeof CLEARED_TRANSCRIPT => {
  deleteTranscriptRows(ctx, card);
  return CLEARED_TRANSCRIPT;
};

/**
 * `storeCardTranscript`: replaces the transcript's rows (at most 32 parts)
 * and answers the card fields that describe it.
 */
export const storeCardTranscript = (
  ctx: WriteContext,
  card: Pick<CardDoc, "_id" | "aiTranscriptCharCount" | "userId">,
  transcript: string
): Pick<CardDoc, "aiTranscriptCharCount" | "aiTranscriptPreview"> => {
  deleteTranscriptRows(ctx, card);
  if (!transcript) {
    return CLEARED_TRANSCRIPT;
  }
  const allParts = splitTextByBytes(transcript);
  const parts = allParts.slice(0, MAX_TRANSCRIPT_PARTS);
  const truncated = parts.length < allParts.length;
  const stored = truncated ? parts.join("") : transcript;
  const charCount = codePointLength(stored);
  for (const [part, text] of parts.entries()) {
    ctx.docs.insert(cardTextContents, {
      cardId: card._id,
      userId: card.userId,
      kind: "transcript",
      text,
      part,
      charCount,
      truncated,
    });
  }
  return {
    aiTranscriptCharCount: charCount,
    aiTranscriptPreview: transcriptPreview(stored),
  };
};
