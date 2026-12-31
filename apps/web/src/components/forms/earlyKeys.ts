import { Effect } from "effect";
import { NOTE_WINDOW_ATTRIBUTE } from "@/components/note-window/noteWindowAttribute";
import { isTypingTarget } from "@/lib/keyboardShortcuts";

/** Longer than the window takes to load, even on a slow connection. */
const LONGEST_WAIT = "15 seconds";

const typed = ({ key }: KeyboardEvent) => {
  // eslint-disable-next-line teak/no-bare-enter -- The listener below leaves composing keys alone.
  if (key === "Enter") {
    return "\n";
  }
  return key.length === 1 ? key : null;
};

const isInNoteWindow = (target: EventTarget | null) =>
  target instanceof Element &&
  target.closest(`[${NOTE_WINDOW_ATTRIBUTE}]`) !== null;

/**
 * Keeps what is typed between asking for a new note and its window taking the
 * focus, while its code may still be on the way. Those keys would be lost, or
 * run the page's shortcuts.
 */
export const catchEarlyKeys = (
  isOpen: () => boolean,
  write: (edit: (draft: string) => string) => void
) =>
  Effect.callback<void>((resume) => {
    if (isInNoteWindow(document.activeElement)) {
      resume(Effect.void);
      return Effect.void;
    }
    const caught = new AbortController();
    const { signal } = caught;
    const finish = () => {
      caught.abort();
      resume(Effect.void);
    };
    window.addEventListener(
      "keydown",
      (event) => {
        if (!isOpen()) {
          finish();
          return;
        }
        const isShortcut = event.metaKey || event.ctrlKey;
        if (event.isComposing || isShortcut || isTypingTarget(event.target)) {
          return;
        }
        const text = typed(event);
        if (text === null && event.key !== "Backspace") {
          return;
        }
        event.preventDefault();
        event.stopImmediatePropagation();
        // The key that opened the window may still be held.
        if (!event.repeat) {
          write((draft) => (text === null ? draft.slice(0, -1) : draft + text));
        }
      },
      { capture: true, signal }
    );
    window.addEventListener(
      "focusin",
      ({ target }) => {
        // Its buttons are no place to write yet.
        if (isInNoteWindow(target) && isTypingTarget(target)) {
          finish();
        }
      },
      { signal }
    );
    return Effect.sync(() => caught.abort());
  }).pipe(Effect.timeoutOption(LONGEST_WAIT), Effect.asVoid);
