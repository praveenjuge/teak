import { isHiddenTagList } from "@teak/shared/cards/tags";
import { cardSiteHost } from "@teak/shared/utils/urlHost";
import { urlKey } from "@teak/shared/utils/urlKey";
import type { Doc } from "../documents/model";

type CardDoc = Doc<"cards">;

export type DerivedCardFields = Pick<
  CardDoc,
  "aiPending" | "isHidden" | "urlHost" | "urlKey"
>;

const DERIVED_CARD_FIELDS = [
  "aiPending",
  "isHidden",
  "urlHost",
  "urlKey",
] as const satisfies readonly (keyof DerivedCardFields)[];

type DerivedFromFields = Pick<
  CardDoc,
  | "aiSummary"
  | "aiTags"
  | "aiTranscriptCharCount"
  | "sourceUrl"
  | "tags"
  | "url"
>;

export const cardNeedsAiMetadata = (
  card: Pick<CardDoc, "aiSummary" | "aiTags" | "aiTranscriptCharCount">
): boolean =>
  card.aiSummary === undefined &&
  card.aiTags === undefined &&
  card.aiTranscriptCharCount === undefined;

export const deriveCardFields = (
  card: DerivedFromFields
): DerivedCardFields => ({
  aiPending: cardNeedsAiMetadata(card) ? true : undefined,
  isHidden: isHiddenTagList(card.tags) ? true : undefined,
  urlHost: cardSiteHost(card) ?? undefined,
  urlKey: card.url ? urlKey(card.url) : undefined,
});

export const changedDerivedFields = (
  card: Partial<CardDoc>,
  next: DerivedCardFields
): Partial<DerivedCardFields> => {
  const before = new Map<string, unknown>(Object.entries(card));
  const after = new Map<string, unknown>(Object.entries(next));
  return Object.fromEntries(
    DERIVED_CARD_FIELDS.filter(
      (field) => before.get(field) !== after.get(field)
    ).map((field) => [field, after.get(field)])
  ) as Partial<DerivedCardFields>;
};
