import { Effect, Schema } from "effect";
import * as Command from "effect/ui/Command";
import { nearestRemainingCardIds } from "@/lib/cardNeighbors";
import { focusOnceLost } from "@/lib/returnFocus";
import { CARD_ID_ATTRIBUTE, cardElement } from "../cards/cardElement";

export const GRID_SELECTOR = "[data-slot='card-grid']";

const sameOrder = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id, index) => id === b[index]);

/** Puts the focus back on the grid when a card opened from it closes. */
export const makeGridFocus = () => {
  let opened = false;
  let shown: readonly string[] = [];
  /** The lists the grid showed while a card opened from it was open. */
  let before: readonly (readonly string[])[] = [];
  return {
    /** A card was opened from the grid, so the grid takes the focus back. */
    opened: () => {
      opened = true;
      before = [];
    },
    /** The cards the grid shows now, in order. */
    shows: (cardIds: readonly string[]) => {
      if (!sameOrder(shown, cardIds)) {
        before = opened ? [shown, ...before] : [];
        shown = cardIds;
      }
    },
    /** Focuses the card, or the nearest one left if it went. */
    returnTo: (cardId: string): boolean => {
      if (!opened) {
        return false;
      }
      opened = false;
      const grid = document.querySelector<HTMLElement>(GRID_SELECTOR);
      const element =
        cardElement(grid, cardId) ??
        // Pinned while it was open, it moved to the row above the grid.
        cardElement(document, cardId) ??
        nearestRemainingCardIds(
          before.find((ids) => ids.includes(cardId)) ?? [],
          shown,
          cardId
        )
          .map((id) => cardElement(grid, id))
          .find((found) => found !== null);
      if (!element) {
        return false;
      }
      // Its tile stayed in view, unless the person scrolled on from it.
      element.focus({ preventScroll: true });
      return true;
    },
  };
};

/** The grid's own place in the page's Tab order: its last focused card. */
export const gridTabStop = (grid: ParentNode | null = document) =>
  grid?.querySelector<HTMLElement>(`[${CARD_ID_ATTRIBUTE}][tabindex="0"]`);

/**
 * Focuses `cardId` once what had the focus is gone (its menu, or a dialog the
 * grid opened), or the nearest of `cardIds` when the card itself went. The
 * last card takes the grid with it, so this goes on without the grid.
 */
export const FocusGrid = Command.make(
  "FocusGrid",
  {
    args: {
      cardId: Schema.NullOr(Schema.String),
      cardIds: Schema.Array(Schema.String),
    },
  },
  ({ cardId, cardIds }) =>
    focusOnceLost(
      () =>
        (cardId === null
          ? null
          : (cardElement(document, cardId) ??
            nearestRemainingCardIds(
              cardIds,
              cardIds.filter((id) => id !== cardId),
              cardId
            )
              .map((id) => cardElement(document, id))
              .find((found) => found !== null))) ?? gridTabStop()
    ).pipe(
      Effect.forkDetach({ startImmediately: true }),
      Effect.as({ _tag: "Refocused" } as const)
    )
);
