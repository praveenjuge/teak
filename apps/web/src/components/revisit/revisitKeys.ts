import { isTypingTarget, REVISIT_KEYS } from "@/lib/keyboardShortcuts";

export type RevisitKeyAction = "archive" | "details" | "keep" | "undo";

const SPACE_CONTROL_SELECTOR =
  "button, a[href], summary, select, [role='button'], [role='link'], [role='checkbox'], [role='switch'], [role='menuitem'], [role='tab'], [role='radio'], [role='option']";

export function revisitKeyAction(event: {
  altKey: boolean;
  ctrlKey: boolean;
  key: string;
  metaKey: boolean;
  repeat: boolean;
  target?: EventTarget | null;
}): RevisitKeyAction | null {
  if (
    event.repeat ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    isTypingTarget(event.target ?? null)
  ) {
    return null;
  }
  if (
    event.key === " " &&
    event.target instanceof Element &&
    event.target.closest(SPACE_CONTROL_SELECTOR)
  ) {
    return null;
  }
  switch (event.key) {
    case "ArrowLeft":
      return "archive";
    case "ArrowRight":
      return "keep";
    case " ":
      return "details";
    default:
      break;
  }
  const letter = event.key.toLowerCase();
  if (letter === REVISIT_KEYS.archive) {
    return "archive";
  }
  if (letter === REVISIT_KEYS.keep) {
    return "keep";
  }
  return letter === REVISIT_KEYS.undo ? "undo" : null;
}
