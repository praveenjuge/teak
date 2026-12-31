import { Effect, Schedule } from "effect";
import { focusMain } from "@/components/app-shell/mainContent";

export function focusedElement(): HTMLElement | null {
  if (typeof document === "undefined") {
    return null;
  }
  const focused = document.activeElement;
  return focused instanceof HTMLElement && focused !== document.body
    ? focused
    : null;
}

/** Focuses `target`, unless something else took the focus meanwhile. */
export const giveFocusBack = (target: HTMLElement | null | undefined) => {
  if (
    target?.isConnected &&
    (target.tabIndex < 0 ||
      document.activeElement === document.body ||
      target.closest("[role=dialog]")?.contains(document.activeElement))
  ) {
    target.focus({ preventScroll: true });
  }
};

/**
 * Focuses `place` once what had the focus is gone. A dialog on its way out
 * looks for its own opener first and a list can still be on its way, so this
 * waits up to a second for both, then gives the page itself the focus.
 */
export const focusOnceLost = (place: () => HTMLElement | null | undefined) =>
  Effect.sync(() => {
    const found = document.activeElement === document.body && place();
    if (found) {
      found.focus({ preventScroll: true });
    }
    return Boolean(found);
  }).pipe(
    Effect.repeat({
      schedule: Schedule.spaced("50 millis"),
      times: 20,
      until: (placed) => placed,
    }),
    Effect.andThen(
      Effect.suspend(() =>
        document.activeElement === document.body ? focusMain : Effect.void
      )
    )
  );
