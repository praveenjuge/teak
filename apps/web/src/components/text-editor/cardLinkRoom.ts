import type { Rect } from "effect/ui/kit/Positioning";

const AVOID_GAP = 4;

/**
 * The part of the viewport the menu may use: above any of the editor's
 * `[data-editor-avoid]` controls (the composer's Save) that sit below the
 * caret, and below those above it (Focus's top bar), so it never covers them.
 */
export function cardLinkMenuBoundary(
  caret: Pick<DOMRect, "bottom" | "top">,
  avoid: Pick<DOMRect, "bottom" | "height" | "top" | "width">[],
  viewport: { height: number; width: number }
): Rect {
  let top = 0;
  let bottom = viewport.height;
  for (const rect of avoid) {
    if (rect.width === 0 || rect.height === 0) {
      continue;
    }
    if (rect.top >= caret.bottom) {
      bottom = Math.min(bottom, rect.top - AVOID_GAP);
    } else if (rect.bottom <= caret.top) {
      top = Math.max(top, rect.bottom + AVOID_GAP);
    }
  }
  return {
    x: 0,
    y: top,
    width: viewport.width,
    height: Math.max(0, bottom - top),
  };
}

export const avoidedRects = (editor: HTMLElement) =>
  Array.from(
    editor
      .closest("form, [role='dialog']")
      ?.querySelectorAll<HTMLElement>("[data-editor-avoid]") ?? [],
    (element) => element.getBoundingClientRect()
  );
