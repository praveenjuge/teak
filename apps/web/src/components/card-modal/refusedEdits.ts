import * as Atom from "effect/reactivity/Atom";
import type { TextField, TextUpdate } from "./cardEdits";

type RefusedEdits = ReadonlyMap<string, readonly TextUpdate[]>;

/**
 * What was written in a card and couldn't be saved, by card. A save can be
 * refused after its card has closed, and the text waits here until the card
 * opens again.
 */
export const refusedEditsAtom = Atom.make<RefusedEdits>(new Map()).pipe(
  Atom.keepAlive
);

/** Takes in how saving a card's `updates` went. */
export const saveAnswered = (
  cardId: string,
  updates: readonly TextUpdate[],
  refused: readonly TextUpdate[]
) =>
  Atom.update(refusedEditsAtom, (before) => {
    const answered = new Set<TextField>(updates.map(({ field }) => field));
    const left = [
      ...(before.get(cardId) ?? []).filter(({ field }) => !answered.has(field)),
      ...refused,
    ];
    if (left.length === 0 && !before.has(cardId)) {
      return before;
    }
    const now = new Map(before);
    if (left.length > 0) {
      now.set(cardId, left);
    } else {
      now.delete(cardId);
    }
    return now;
  });
