import {
  codePointLength,
  truncateCodePoints,
} from "@teak/shared/utils/codePoints";
import { Effect } from "effect";
import type { Doc } from "../../../backend/documents/model";
import { cardTextContents } from "../../../backend/vault/schema";
import type { WriteContext } from "../../../backend/writes/context";
import { SEARCH_PREFIX_MAX_BYTES } from "../../../storage/documentText";

type CardDoc = Doc<"cards">;
export type TextRow = Doc<"cardTextContents">;
type NewTextRow = Omit<TextRow, "id" | "creationTime">;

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

const cardTextRows = (
  ctx: WriteContext,
  cardId: string
): Effect.Effect<TextRow[]> =>
  ctx.docs.all<TextRow>(
    cardTextContents,
    ctx.docs
      .sql`WHERE card_id = ${cardId} ORDER BY creation_time, id LIMIT ${MAX_TEXT_ROWS_PER_CARD}`
  );

export const textRowOf = Effect.fnUntraced(function* (
  ctx: WriteContext,
  cardId: string,
  kind: "article" | "document"
): Effect.fn.Return<TextRow | null> {
  return (
    (yield* cardTextRows(ctx, cardId)).find((row) => row.kind === kind) ?? null
  );
});

export const writeTextRow = Effect.fnUntraced(function* (
  ctx: WriteContext,
  existing: TextRow | null,
  row: NewTextRow
): Effect.fn.Return<void> {
  if (!existing) {
    yield* ctx.docs.insert(cardTextContents, row);
    return;
  }
  if (
    existing.sourceKey !== row.sourceKey ||
    existing.text !== row.text ||
    existing.charCount !== row.charCount ||
    existing.truncated !== row.truncated
  ) {
    yield* ctx.docs.replace(cardTextContents, existing.id, row);
  }
});

const deleteTranscriptRows = Effect.fnUntraced(function* (
  ctx: WriteContext,
  card: Pick<CardDoc, "id" | "aiTranscriptCharCount">
) {
  if (card.aiTranscriptCharCount === undefined) {
    return;
  }
  for (const row of yield* cardTextRows(ctx, card.id)) {
    if (row.kind === "transcript") {
      yield* ctx.docs.delete(cardTextContents, row.id);
    }
  }
});

export const CLEARED_TRANSCRIPT = {
  aiTranscriptCharCount: undefined,
  aiTranscriptPreview: undefined,
} as const;

export const clearCardTranscript = Effect.fnUntraced(function* (
  ctx: WriteContext,
  card: Pick<CardDoc, "id" | "aiTranscriptCharCount">
): Effect.fn.Return<typeof CLEARED_TRANSCRIPT> {
  yield* deleteTranscriptRows(ctx, card);
  return CLEARED_TRANSCRIPT;
});

export const storeCardTranscript = Effect.fnUntraced(function* (
  ctx: WriteContext,
  card: Pick<CardDoc, "id" | "aiTranscriptCharCount">,
  transcript: string
): Effect.fn.Return<
  Pick<CardDoc, "aiTranscriptCharCount" | "aiTranscriptPreview">
> {
  yield* deleteTranscriptRows(ctx, card);
  if (!transcript) {
    return CLEARED_TRANSCRIPT;
  }
  const allParts = splitTextByBytes(transcript);
  const parts = allParts.slice(0, MAX_TRANSCRIPT_PARTS);
  const truncated = parts.length < allParts.length;
  const stored = truncated ? parts.join("") : transcript;
  const charCount = codePointLength(stored);
  for (const [part, text] of parts.entries()) {
    yield* ctx.docs.insert(cardTextContents, {
      cardId: card.id,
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
});
