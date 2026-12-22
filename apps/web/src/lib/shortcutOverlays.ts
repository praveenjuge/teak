import * as Atom from "effect/reactivity/Atom";
import type { AppActionId } from "./appCommands";
import { SHORTCUTS_DIALOG_ATTRIBUTE } from "./keyboardShortcuts";

/** What a shortcut or a row of the command palette does. */
export type AppCommand =
  | { readonly kind: "action"; readonly id: AppActionId }
  | { readonly kind: "card"; readonly cardId: string }
  | { readonly kind: "navigate"; readonly href: string }
  | { readonly kind: "search"; readonly query: string };

interface Overlays {
  /** Whether the shortcuts were ever listed, so their code is needed. */
  readonly listed: boolean;
  /**
   * Runs once the open one has closed, in place of giving focus back: until
   * then its focus trap pulls back any focus the command moves.
   */
  readonly next: AppCommand | null;
  readonly open: "palette" | "shortcuts" | null;
  /** What had focus before, which gets it back. */
  readonly returnTo: HTMLElement | null;
  /** Whether the palette was ever open, so it is drawn from then on. */
  readonly searched: boolean;
}

/** The command palette and the list of shortcuts, one open at a time. */
export const shortcutOverlaysAtom = Atom.make<Overlays>({
  listed: false,
  open: null,
  returnTo: null,
  next: null,
  searched: false,
}).pipe(Atom.keepAlive);

const focused = () => {
  const { activeElement } = document;
  return activeElement instanceof HTMLElement && activeElement !== document.body
    ? activeElement
    : null;
};

export const openOverlay = (open: NonNullable<Overlays["open"]>) =>
  Atom.update(shortcutOverlaysAtom, ({ listed, searched }) => ({
    listed: listed || open === "shortcuts",
    next: null,
    open,
    returnTo: focused(),
    searched: searched || open === "palette",
  }));

export const closeOverlay = (next: AppCommand | null = null) =>
  Atom.update(shortcutOverlaysAtom, (now) => ({ ...now, open: null, next }));

/** Whether the list of shortcuts is drawn, so closing it says when it's done. */
export const shortcutsAreShown = () =>
  document.querySelector(`[${SHORTCUTS_DIALOG_ATTRIBUTE}]`) !== null;
