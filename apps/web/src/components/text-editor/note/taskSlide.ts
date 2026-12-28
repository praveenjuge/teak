const TASK_SLIDE_MS = 220;

/** Slides the to-dos that moved from where they were. */
export const slideFrom = (tops: ReadonlyMap<HTMLElement, number>) => {
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
    return;
  }
  for (const [item, top] of tops) {
    const by = top - item.getBoundingClientRect().top;
    if (Math.abs(by) >= 0.5 && typeof item.animate === "function") {
      item.animate(
        [{ transform: `translateY(${by}px)` }, { transform: "none" }],
        { duration: TASK_SLIDE_MS, easing: "cubic-bezier(0.2, 0, 0, 1)" }
      );
    }
  }
};
