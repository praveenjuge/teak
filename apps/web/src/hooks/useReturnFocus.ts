import { useRef } from "react";

function focusedElement(): HTMLElement | null {
  if (typeof document === "undefined") {
    return null;
  }
  const focused = document.activeElement;
  return focused instanceof HTMLElement && focused !== document.body
    ? focused
    : null;
}

/**
 * Gives focus back to what had it when a dialog opened, once the dialog's
 * exit is over: the parent modal can reclaim focus while the nested popup
 * leaves the browser's top layer. `fallback` gets it when that is gone.
 */
export function useDialogReturnFocus(open: boolean) {
  const returnTo = useRef<HTMLElement | null>(null);
  const wasOpen = useRef(false);
  if (open && !wasOpen.current) {
    returnTo.current = focusedElement();
  }
  wasOpen.current = open;

  return (fallback?: HTMLElement | null) => {
    if (open) {
      return;
    }
    const target = returnTo.current?.isConnected ? returnTo.current : fallback;
    returnTo.current = null;
    if (
      target &&
      (target.tabIndex < 0 ||
        document.activeElement === document.body ||
        target.closest("[role=dialog]")?.contains(document.activeElement))
    ) {
      target.focus({ preventScroll: true });
    }
  };
}
