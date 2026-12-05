import type { Doc } from "@teak/convex/_generated/dataModel";
import { isHiddenTagList } from "@teak/convex/shared/tags";
import { cardSiteHost } from "@teak/convex/shared/utils/urlHost";
import { urlKey } from "@teak/convex/shared/utils/urlKey";

// `card/derivedFields.ts`: the fields every card stores only so an index can
// find it (its site, its link's key for duplicate checks, whether a hidden
// tag hides it, whether it still waits for AI metadata). Every card write
// sets them from the rest of the card.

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

const DERIVED_FROM_FIELDS = [
  "aiSummary",
  "aiTags",
  "aiTranscriptCharCount",
  "sourceUrl",
  "tags",
  "url",
] as const satisfies readonly (keyof CardDoc)[];

export const cardNeedsAiMetadata = (
  card: Pick<CardDoc, "aiSummary" | "aiTags" | "aiTranscriptCharCount">
): boolean =>
  card.aiSummary === undefined &&
  card.aiTags === undefined &&
  card.aiTranscriptCharCount === undefined;

export const deriveCardFields = (
  card: Pick<CardDoc, (typeof DERIVED_FROM_FIELDS)[number]>
): DerivedCardFields => ({
  aiPending: cardNeedsAiMetadata(card) ? true : undefined,
  isHidden: isHiddenTagList(card.tags) ? true : undefined,
  urlHost: cardSiteHost(card) ?? undefined,
  urlKey: card.url ? urlKey(card.url) : undefined,
});

/** The derived fields whose value `next` changes on `card` (`changedDerivedFields`). */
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
