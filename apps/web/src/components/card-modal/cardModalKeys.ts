import { Schema } from "effect";
import { type CardActionId, cardActionsForKey } from "../../lib/cardActions";
import {
  DIALOG_KEYS,
  type DialogKeyAction,
  OPEN_CARD_LINK_KEYS,
} from "../../lib/cardDialogKeys";
import {
  isEditNoteKey,
  isTypingTarget,
  LIGHTBOX_ATTRIBUTE,
  OPEN_OVERLAYS,
} from "../../lib/keyboardShortcuts";
import { isApplePlatform, isModKey } from "../../lib/platform";

export type CardModalKeyAction = DialogKeyAction | CardActionId | "edit";
export const DialogKey = Schema.declare(
  (value: unknown): value is CardModalKeyAction => typeof value === "string"
);

const PANEL_FIELD = "data-panel-field";
type PanelField = "notes" | "tags";

/** Marks a field in the card's panel that a key moves the focus to. */
export const panelFieldAttribute = (field: PanelField) => ({
  [PANEL_FIELD]: field,
});

export const focusPanelField = (dialog: Element | null, field: PanelField) =>
  dialog?.querySelector<HTMLElement>(`[${PANEL_FIELD}="${field}"]`)?.focus();

/**
 * On Apple platforms Backspace is the Delete key (⌫). ⌘↵ (Ctrl+Enter
 * elsewhere) opens the card, except in a field, where it saves.
 */
export function cardModalKeyAction(
  event: {
    altKey: boolean;
    ctrlKey: boolean;
    isComposing?: boolean;
    key: string;
    metaKey: boolean;
    repeat?: boolean;
    shiftKey: boolean;
    target: EventTarget | null;
  },
  apple = isApplePlatform()
): CardModalKeyAction | null {
  if (event.isComposing || isTypingTarget(event.target)) {
    return null;
  }
  if (isEditNoteKey(event, apple) && !event.repeat) {
    return "edit";
  }
  if (
    event.key === OPEN_CARD_LINK_KEYS[1] &&
    isModKey(event, apple) &&
    !(event.altKey || event.shiftKey || event.repeat)
  ) {
    return "open";
  }
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
    return null;
  }
  if (
    event.target instanceof Element &&
    event.target.closest(
      `video, audio, iframe, [role='slider'], [role='menu'], [${LIGHTBOX_ATTRIBUTE}]`
    )
  ) {
    return null;
  }
  const action: CardModalKeyAction | undefined =
    cardActionsForKey(event.key, "dialog", apple).at(0) ??
    DIALOG_KEYS[event.key.length === 1 ? event.key.toLowerCase() : event.key];
  if (!action) {
    return null;
  }
  if (event.repeat && action !== "previous" && action !== "next") {
    return null;
  }
  return action;
}

const OTHER_OVERLAYS = OPEN_OVERLAYS.join(", ");

/**
 * Whether Escape should close the card dialog although a tooltip is open: the
 * tooltip would take the first Escape for itself, so closing the card took two
 * presses. A menu or a dialog over the card keeps its own Escape.
 */
export function escapeClosesOverTooltip(
  dialog: Element | null,
  root: ParentNode = document
): boolean {
  if (!(dialog && root.querySelector("[data-slot='tooltip-content']"))) {
    return false;
  }
  return Array.from(root.querySelectorAll(OTHER_OVERLAYS)).every(
    (overlay) => overlay === dialog
  );
}
