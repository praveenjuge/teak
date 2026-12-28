import type { PatchCardPayload } from "../types/messages";

export interface CardFields {
  readonly notes: string;
  readonly tags: readonly string[];
}

export const EMPTY_FIELDS: CardFields = { notes: "", tags: [] };

const sameTags = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((tag, index) => tag === b[index]);

export const changeBetween = (
  cardId: string,
  next: CardFields,
  base: CardFields
): PatchCardPayload | null => {
  const change: PatchCardPayload = { cardId };
  if (!sameTags(next.tags, base.tags)) {
    change.tags = [...next.tags];
  }
  if (next.notes !== base.notes) {
    change.notes = next.notes;
  }
  return change.tags === undefined && change.notes === undefined
    ? null
    : change;
};

export const confirmChange = (
  confirmed: CardFields,
  change: PatchCardPayload
): CardFields => ({
  notes: change.notes ?? confirmed.notes,
  tags: change.tags ?? confirmed.tags,
});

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
