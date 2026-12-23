import { Clock, Effect } from "effect";
import { listen } from "@/lib/scoped";
import { isTypingTarget, OVERLAY_SELECTOR } from "./keyboardShortcuts";

export interface KeyboardShortcut {
  /** An open overlay with this attribute doesn't turn the shortcut off. */
  readonly alsoOver?: string;
  /** One key, or two in a row with a space between. */
  readonly keys: string;
  readonly run: () => void;
  readonly when?: () => boolean;
}

export const SHORTCUT_SEQUENCE_TIMEOUT_MS = 1000;

const openOverlays = (): Element[] =>
  Array.from(document.querySelectorAll(OVERLAY_SELECTOR));

const shortcutKey = (event: KeyboardEvent): string | null => {
  if (event.ctrlKey || event.metaKey || event.altKey) {
    return null;
  }
  const { key } = event;
  if (key.length !== 1) {
    return null;
  }
  const lower = key.toLowerCase();
  if (event.shiftKey && lower !== key.toUpperCase()) {
    return null;
  }
  return lower;
};

/** Runs the page's shortcuts, read at each key, while the Scope is open. */
export const followShortcuts = Effect.fnUntraced(function* (
  current: () => readonly KeyboardShortcut[]
) {
  const clock = yield* Clock.Clock;
  let pending: { at: number; key: string } | null = null;
  yield* listen(
    document,
    "keydown",
    (event: KeyboardEvent) => {
      const before = pending;
      if (
        event.defaultPrevented ||
        event.isComposing ||
        isTypingTarget(event.target)
      ) {
        pending = null;
        return;
      }
      const overlays = openOverlays();
      const usable = current().filter(
        ({ alsoOver }) =>
          overlays.length === 0 ||
          (alsoOver !== undefined &&
            overlays.every((overlay) => overlay.hasAttribute(alsoOver)))
      );
      const key = shortcutKey(event);
      if (usable.length === 0 || key === null) {
        pending = null;
        return;
      }
      if (event.repeat) {
        return;
      }
      pending = null;
      const all = usable.filter((shortcut) => shortcut.when?.() ?? true);
      const sequence =
        before &&
        clock.currentTimeMillisUnsafe() - before.at <=
          SHORTCUT_SEQUENCE_TIMEOUT_MS
          ? all.find((shortcut) => shortcut.keys === `${before.key} ${key}`)
          : undefined;
      if (
        !sequence &&
        all.some((shortcut) => shortcut.keys.startsWith(`${key} `))
      ) {
        pending = { at: clock.currentTimeMillisUnsafe(), key };
        event.stopPropagation();
        return;
      }
      const found = sequence ?? all.find((shortcut) => shortcut.keys === key);
      if (found) {
        event.preventDefault();
        event.stopPropagation();
        found.run();
      }
    },
    { capture: true }
  );
});
