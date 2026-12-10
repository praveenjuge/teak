import type { Messages } from "@teak/i18n";
import type { BulkCardAction } from "@teak/shared/bulkCardActions";
import { type CopyableCard, cardCopyKind } from "./cardCopy";
import { isApplePlatform } from "./platform";

export type CardActionId =
  | "favorite"
  | "pin"
  | "addTags"
  | "archive"
  | "moveToTrash"
  | "restore"
  | "deleteForever"
  | "select"
  | "done"
  | "copy";

export type CardKeySurface = "grid" | "dialog";

export type CardMenuSurface = "grid" | "strip";

export type CardView = "library" | "archive" | "trash";

export type SelectionAction = BulkCardAction | "copyLinks" | "deleteForever";

export interface ActionCard extends CopyableCard {
  isArchived?: boolean;
  isDeleted?: boolean;
  isFavorited?: boolean;
  isPinned?: boolean;
  type?: string;
}

export interface SelectionContext {
  allSelectedFavorited: boolean;
  view: CardView;
}

type CardMenuLabel = keyof Messages["cards"]["menu"];

interface CardActionDefinition {
  actsWhileSelecting?: true;
  available: (card: ActionCard) => boolean;
  key?: string;
  keySurfaces: readonly CardKeySurface[];
  label?: (card: ActionCard) => CardMenuLabel;
  menus: readonly CardMenuSurface[];
  onSelection?: (context: SelectionContext) => SelectionAction | null;
}

const DELETE_KEY = "Delete";
const BOTH: readonly CardKeySurface[] = ["grid", "dialog"];
const EVERY_MENU: readonly CardMenuSurface[] = ["grid", "strip"];

const inLibrary = (card: ActionCard) => !card.isDeleted;
const inTrash = (card: ActionCard) => Boolean(card.isDeleted);

export const CARD_ACTIONS: Record<CardActionId, CardActionDefinition> = {
  favorite: {
    available: inLibrary,
    key: "f",
    keySurfaces: BOTH,
    menus: EVERY_MENU,
    label: (card) => (card.isFavorited ? "unfavorite" : "favorite"),
    onSelection: ({ allSelectedFavorited, view }) => {
      if (view === "trash") {
        return null;
      }
      return allSelectedFavorited ? "unfavorite" : "favorite";
    },
  },
  // Pins are one card at a time, and nothing in Trash or Archive is pinned.
  pin: {
    available: (card) => !(card.isDeleted || card.isArchived),
    key: "p",
    keySurfaces: BOTH,
    menus: EVERY_MENU,
    label: (card) => (card.isPinned ? "unpin" : "pin"),
  },
  addTags: {
    available: inLibrary,
    key: "t",
    keySurfaces: BOTH,
    menus: EVERY_MENU,
    label: () => "addTags",
    onSelection: ({ view }) => (view === "trash" ? null : "addTags"),
  },
  archive: {
    available: inLibrary,
    key: "e",
    keySurfaces: BOTH,
    menus: EVERY_MENU,
    label: (card) => (card.isArchived ? "unarchive" : "archive"),
    onSelection: ({ view }) => {
      if (view === "trash") {
        return null;
      }
      return view === "archive" ? "unarchive" : "archive";
    },
  },
  moveToTrash: {
    available: inLibrary,
    key: DELETE_KEY,
    keySurfaces: BOTH,
    menus: EVERY_MENU,
    label: () => "moveToTrash",
    onSelection: ({ view }) => (view === "trash" ? "deleteForever" : "delete"),
  },
  restore: {
    available: inTrash,
    keySurfaces: [],
    menus: ["grid"],
    label: () => "restore",
  },
  deleteForever: {
    available: inTrash,
    key: DELETE_KEY,
    keySurfaces: ["grid"],
    menus: ["grid"],
    label: () => "deleteForever",
    onSelection: ({ view }) => (view === "trash" ? "deleteForever" : "delete"),
  },
  select: {
    actsWhileSelecting: true,
    available: () => true,
    key: "x",
    keySurfaces: ["grid"],
    menus: ["grid"],
    label: () => "select",
  },
  done: {
    available: (card) => card.type === "link" && !card.isDeleted,
    key: "d",
    keySurfaces: ["dialog"],
    menus: [],
  },
  // C in the open card; a focused card in a grid takes ⌘C or Ctrl+C
  // (`copyCardShortcut`), as anything selected on a page does.
  copy: {
    available: (card) => cardCopyKind(card) !== null,
    key: "c",
    keySurfaces: ["dialog"],
    menus: EVERY_MENU,
    label: (card) => {
      const kind = cardCopyKind(card);
      if (kind === "image") {
        return "copyImage";
      }
      return kind === "link" ? "copyLink" : "copyText";
    },
  },
};

const CARD_ACTION_IDS = Object.keys(CARD_ACTIONS) as CardActionId[];

const cardActionsIn = (menu: CardMenuSurface): ReadonlySet<CardActionId> =>
  new Set(
    CARD_ACTION_IDS.filter((id) => CARD_ACTIONS[id].menus.includes(menu))
  );

export const GRID_CARD_ACTIONS = cardActionsIn("grid");

export const STRIP_CARD_ACTIONS = cardActionsIn("strip");

export const cardActionAvailable = (
  id: CardActionId,
  card: ActionCard
): boolean => CARD_ACTIONS[id].available(card);

export const cardActionLabel = (
  id: CardActionId,
  card: ActionCard
): CardMenuLabel | undefined => CARD_ACTIONS[id].label?.(card);

const pressesKey = (
  key: string,
  pressed: string,
  surface: CardKeySurface,
  apple: boolean
) => {
  if (key === DELETE_KEY) {
    return (
      pressed === DELETE_KEY ||
      (pressed === "Backspace" && (surface === "grid" || apple))
    );
  }
  return pressed.toLowerCase() === key;
};

export const cardActionsForKey = (
  pressed: string,
  surface: CardKeySurface,
  apple = isApplePlatform()
): CardActionId[] =>
  CARD_ACTION_IDS.filter((id) => {
    const { key, keySurfaces } = CARD_ACTIONS[id];
    return (
      key !== undefined &&
      keySurfaces.includes(surface) &&
      pressesKey(key, pressed, surface, apple)
    );
  });

export const cardActionForKey = (
  pressed: string,
  surface: CardKeySurface,
  card: ActionCard,
  apple = isApplePlatform()
): CardActionId | null =>
  cardActionsForKey(pressed, surface, apple).find((id) =>
    cardActionAvailable(id, card)
  ) ?? null;

export interface MenuShortcut {
  keys: string;
  label: string;
}

export const cardActionKeyName = (id: CardActionId): string | undefined => {
  const key = CARD_ACTIONS[id].key;
  return key && key.length === 1 ? key.toUpperCase() : key;
};

/** The browser calls the Mac's Delete key (⌫) Backspace. */
export function cardActionShortcut(
  id: CardActionId,
  apple = isApplePlatform()
): MenuShortcut | undefined {
  const key = CARD_ACTIONS[id].key;
  if (!key) {
    return;
  }
  if (key === DELETE_KEY) {
    return apple
      ? { keys: "Backspace", label: "⌫" }
      : { keys: "Delete", label: "Del" };
  }
  const name = key.toUpperCase();
  return { keys: name, label: name };
}

export const copyCardShortcut = (apple = isApplePlatform()): MenuShortcut =>
  apple
    ? { keys: "Meta+C", label: "⌘C" }
    : { keys: "Control+C", label: "Ctrl+C" };

export function selectionKeyAction(
  id: CardActionId,
  context: SelectionContext
): { action: SelectionAction } | "blocked" | null {
  const { onSelection } = CARD_ACTIONS[id];
  if (!onSelection) {
    return null;
  }
  const action = onSelection(context);
  return action ? { action } : "blocked";
}

export function selectionShortcut(
  action: SelectionAction,
  context: SelectionContext,
  apple = isApplePlatform()
): MenuShortcut | undefined {
  const id = CARD_ACTION_IDS.find(
    (candidate) =>
      CARD_ACTIONS[candidate].keySurfaces.includes("grid") &&
      CARD_ACTIONS[candidate].onSelection?.(context) === action
  );
  return id ? cardActionShortcut(id, apple) : undefined;
}

export const actsWhileSelecting = (id: CardActionId): boolean =>
  CARD_ACTIONS[id].actsWhileSelecting === true;

export function cardAriaKeyShortcuts(
  card: ActionCard,
  offered: ReadonlySet<CardActionId>,
  {
    apple = isApplePlatform(),
    selecting = false,
  }: { apple?: boolean; selecting?: boolean } = {}
): string {
  const keys = ["Enter"];
  for (const id of CARD_ACTION_IDS) {
    if (
      offered.has(id) &&
      CARD_ACTIONS[id].keySurfaces.includes("grid") &&
      cardActionAvailable(id, card) &&
      (!selecting || actsWhileSelecting(id))
    ) {
      const shortcut = cardActionShortcut(id, apple);
      if (shortcut) {
        keys.push(shortcut.keys);
      }
    }
  }
  if (offered.has("copy") && cardActionAvailable("copy", card) && !selecting) {
    keys.push(copyCardShortcut(apple).keys);
  }
  return keys.join(" ");
}
