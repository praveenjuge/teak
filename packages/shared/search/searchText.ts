import { cardLinkTokensToText } from "../cardLinks";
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

/** The fields of a card keyword search reads. */
interface TaggedCard {
  aiTags?: readonly string[];
  tags?: readonly string[];
}

type SearchTextCard = Partial<
  Record<
    Exclude<(typeof CARD_SEARCH_TEXT_FIELDS)[number], "aiTranscript">,
    string
  >
> &
  TaggedCard;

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

export const buildCardSearchTags = (card: TaggedCard): string[] =>
  Array.from(
    new Set(
      [...(card.tags ?? []), ...(card.aiTags ?? [])].map(tagKey).filter(Boolean)
    )
  ).sort();
