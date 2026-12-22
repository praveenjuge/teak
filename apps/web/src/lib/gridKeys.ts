import {
  type ActionCard,
  actsWhileSelecting,
  type CardActionId,
  type CardView,
  cardActionAvailable,
  cardActionsForKey,
  type SelectionAction,
  selectionKeyAction,
} from "./cardActions";
import type { GridDirection } from "./gridNavigation";
import { isApplePlatform, isModKey } from "./platform";

export interface GridKeyContext {
  addToFolder: boolean;
  allSelectedFavorited: boolean;
  hasSelection: boolean;
  isSelectionMode: boolean;
  view: CardView;
}

export type GridKeyAction =
  | { type: "move"; direction: GridDirection }
  | { type: "selection"; action: SelectionAction }
  | { type: "card"; action: CardActionId }
  | { type: "cancelSelection" }
  | { type: "blocked" };

const DIRECTIONS: Record<string, GridDirection> = {
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
  j: "next",
  k: "previous",
};

/** Which way a key moves through the grid, if it does. */
export const gridDirection = (
  event: Pick<
    globalThis.KeyboardEvent,
    "altKey" | "ctrlKey" | "key" | "metaKey" | "shiftKey"
  >
): GridDirection | undefined =>
  event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
    ? undefined
    : DIRECTIONS[event.key.length === 1 ? event.key.toLowerCase() : event.key];

export function gridKeyAction(
  key: string,
  context: GridKeyContext,
  card: ActionCard,
  apple = isApplePlatform()
): GridKeyAction | null {
  const direction = DIRECTIONS[key];
  if (direction) {
    return { type: "move", direction };
  }
  if (key === "Escape") {
    return context.isSelectionMode ? { type: "cancelSelection" } : null;
  }
  const ids = cardActionsForKey(key, "grid", apple);
  if (ids.length === 0) {
    return null;
  }
  const selecting = context.addToFolder || context.hasSelection;
  for (const id of ids) {
    const onSelection = selectionKeyAction(id, context);
    if (onSelection !== null && context.addToFolder) {
      return { type: "blocked" };
    }
    if (onSelection !== null && context.hasSelection) {
      return onSelection === "blocked"
        ? { type: "blocked" }
        : { type: "selection", action: onSelection.action };
    }
  }
  const id = ids.find(
    (candidate) =>
      cardActionAvailable(candidate, card) &&
      (!selecting || actsWhileSelecting(candidate))
  );
  return id ? { type: "card", action: id } : null;
}

export const isSelectAllKey = (
  event: GridModKeyEvent,
  apple = isApplePlatform()
): boolean => isModLetter(event, "a", apple);

export const isCopyCardKey = (
  event: GridModKeyEvent,
  apple = isApplePlatform()
): boolean => isModLetter(event, "c", apple);

type GridModKeyEvent = Pick<
  globalThis.KeyboardEvent,
  "altKey" | "ctrlKey" | "key" | "metaKey" | "repeat" | "shiftKey"
>;

const isModLetter = (event: GridModKeyEvent, letter: string, apple: boolean) =>
  isModKey(event, apple) &&
  !(event.altKey || event.shiftKey || event.repeat) &&
  event.key.toLowerCase() === letter;
