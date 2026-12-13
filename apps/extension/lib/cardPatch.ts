import { MAX_TAG_NAME_LENGTH, tagKey } from "@teak/shared/tags";
import { Schema } from "effect";
import type { PatchCardPayload } from "../types/messages";

export const MAX_PATCH_TAGS = 100;
export const MAX_PATCH_NOTES_LENGTH = 100_000;

const CARD_ID = /^[A-Za-z0-9_-]{1,128}$/;

export const isCardId = (value: unknown): value is string =>
  typeof value === "string" && CARD_ID.test(value);

const Tag = Schema.String.check(
  Schema.makeFilter((tag) => {
    const length = tag.trim().length;
    return length > 0 && length <= MAX_TAG_NAME_LENGTH;
  })
);

export const CardId = Schema.String.check(Schema.isPattern(CARD_ID));

export const PatchCardPayloadSchema = Schema.Struct({
  addedTags: Schema.optionalKey(
    Schema.Array(Schema.String).check(Schema.isMaxLength(MAX_PATCH_TAGS))
  ),
  cardId: CardId,
  notes: Schema.optionalKey(
    Schema.NullOr(
      Schema.String.check(Schema.isMaxLength(MAX_PATCH_NOTES_LENGTH))
    )
  ),
  tags: Schema.optionalKey(
    Schema.Array(Tag).check(Schema.isMaxLength(MAX_PATCH_TAGS))
  ),
}).check(
  Schema.makeFilter(
    ({ addedTags, notes, tags }) =>
      (tags !== undefined || notes !== undefined) &&
      (addedTags === undefined ||
        (tags !== undefined &&
          addedTags.every((tag) =>
            tags.some((name) => tagKey(name) === tagKey(tag))
          )))
  )
);

export const isPatchCardPayload: (value: unknown) => value is PatchCardPayload =
  Schema.is(PatchCardPayloadSchema) as never;
