export type DialogKeyAction =
  | "previous"
  | "next"
  | "focusNotes"
  | "open"
  | "toggleReader"
  | "highlight";

export const DIALOG_KEYS: Readonly<Record<string, DialogKeyAction>> = {
  ArrowLeft: "previous",
  ArrowRight: "next",
  k: "previous",
  j: "next",
  n: "focusNotes",
  o: "open",
  r: "toggleReader",
  h: "highlight",
};

/** ⌘↵ (Ctrl+Enter elsewhere) also opens the card, except in a field. */
export const OPEN_CARD_LINK_KEYS = ["Mod", "Enter"] as const;

export const dialogKeyName = (action: DialogKeyAction): string => {
  const key = Object.keys(DIALOG_KEYS).find(
    (candidate) => candidate.length === 1 && DIALOG_KEYS[candidate] === action
  );
  return key ? key.toUpperCase() : "";
};
