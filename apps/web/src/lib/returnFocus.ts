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
