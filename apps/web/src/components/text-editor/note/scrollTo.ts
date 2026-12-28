const SCROLL_MARGIN = 8;

/** Scrolls whatever holds an element until a part of it is in view. */
export const scrollTo = (dom: HTMLElement, part: DOMRect) => {
  let { bottom, top } = part;
  for (
    let holder: HTMLElement | null = dom.parentElement;
    holder;
    holder = holder.parentElement
  ) {
    const isPage = holder === document.documentElement;
    if (!isPage && holder.scrollHeight <= holder.clientHeight) {
      continue;
    }
    const { overflowY } = getComputedStyle(holder);
    if (!isPage && overflowY !== "auto" && overflowY !== "scroll") {
      continue;
    }
    const room = isPage
      ? { bottom: window.innerHeight, top: 0 }
      : holder.getBoundingClientRect();
    const above = room.top + SCROLL_MARGIN - top;
    const below = bottom + SCROLL_MARGIN - room.bottom;
    const by = above > 0 ? -above : Math.max(0, below);
    if (by !== 0) {
      holder.scrollBy({ behavior: "instant", top: by });
      top -= by;
      bottom -= by;
    }
  }
};
