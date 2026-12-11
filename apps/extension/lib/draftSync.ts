import { tagKey } from "@teak/shared/tags";
import type { PatchCardPayload } from "../types/messages";

/** The parts of a card the popup edits: its tags and its note. */
export interface CardFields {
  readonly notes: string;
  readonly tags: readonly string[];
}

export const EMPTY_FIELDS: CardFields = { notes: "", tags: [] };

const sameTags = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((tag, index) => tag === b[index]);

/** The patch that turns `base` into `next`, or null when they match. */
export const changeBetween = (
  cardId: string,
  next: CardFields,
  base: CardFields
): PatchCardPayload | null => {
  const change: PatchCardPayload = { cardId };
  if (!sameTags(next.tags, base.tags)) {
    change.tags = [...next.tags];
    const before = new Set(base.tags.map(tagKey));
    const addedTags = next.tags.filter((tag) => !before.has(tagKey(tag)));
    if (addedTags.length > 0) {
      change.addedTags = addedTags;
    }
  }
  if (next.notes !== base.notes) {
    change.notes = next.notes;
  }
  return change.tags === undefined && change.notes === undefined
    ? null
    : change;
};

/** The card as Teak holds it once `change` was saved. */
export const confirmChange = (
  confirmed: CardFields,
  change: PatchCardPayload
): CardFields => ({
  notes: change.notes ?? confirmed.notes,
  tags: change.tags ?? confirmed.tags,
});

/**
 * What still counts as sent once `change` failed: each field the failed
 * change carried goes back to the saved value, unless a later send already
 * moved it on, so the next save sends it again.
 */
export const unsendFailedChange = (
  sent: CardFields,
  change: PatchCardPayload,
  confirmed: CardFields
): CardFields => ({
  notes:
    change.notes !== undefined && sent.notes === change.notes
      ? confirmed.notes
      : sent.notes,
  tags:
    change.tags !== undefined && sameTags(sent.tags, change.tags)
      ? confirmed.tags
      : sent.tags,
});
