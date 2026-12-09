import { cardLinkTokensToText } from "../cardLinks";
import type { Doc } from "../model";
import { tagKey } from "../tags";

/** The card fields keyword search reads, besides tags and extracted text. */
export const CARD_SEARCH_TEXT_FIELDS = [
  "content",
  "notes",
  "aiSummary",
  "aiTranscript",
  "aiOcrText",
  "metadataTitle",
  "metadataDescription",
] as const;

type SearchTextCard = Partial<
  Pick<
    Doc<"cards">,
    Exclude<(typeof CARD_SEARCH_TEXT_FIELDS)[number], "aiTranscript">
  >
> &
  Pick<Doc<"cards">, "aiTags" | "tags">;

/** A card's highlights as search text: each quote, then its note. */
export const highlightSearchText = (
  highlights: readonly { note?: string | null; quote: string }[]
): string | undefined =>
  highlights
    .flatMap(({ note, quote }) => [quote, note ?? ""])
    .filter((value) => value.trim().length > 0)
    .join("\n") || undefined;

export const buildCardSearchText = (
  card: SearchTextCard,
  extractedText?: string,
  transcript?: string,
  highlightText?: string
): string => {
  const fieldValues = new Map<string, unknown>(Object.entries(card));
  return [
    ...CARD_SEARCH_TEXT_FIELDS.map((field) => {
      if (field === "content" && card.content) {
        return cardLinkTokensToText(card.content);
      }
      return field === "aiTranscript" ? transcript : fieldValues.get(field);
    }),
    ...(card.tags ?? []),
    ...(card.aiTags ?? []),
    extractedText,
    highlightText,
  ]
    .filter(
      (value): value is string =>
        typeof value === "string" && value.trim().length > 0
    )
    .join("\n");
};

export const buildCardSearchTags = (
  card: Pick<Doc<"cards">, "tags" | "aiTags">
): string[] =>
  Array.from(
    new Set(
      [...(card.tags ?? []), ...(card.aiTags ?? [])].map(tagKey).filter(Boolean)
    )
  ).sort();
