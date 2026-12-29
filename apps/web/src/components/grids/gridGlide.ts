import { prefersReducedMotion } from "@/lib/reducedMotion";

export const KEY_ATTRIBUTE = "data-masonry-key";
/** A cell that stays hidden, and has no place yet, until it's measured. */
export const UNMEASURED = "is-unmeasured";

/** Long enough to follow a card with the eye, and over with the panel's fade. */
const GLIDE = { duration: 220, easing: "cubic-bezier(0.2, 0, 0, 1)" };

interface Place {
  readonly height: number;
  readonly left: number;
  readonly top: number;
}

const onScreen = (top: number, height: number) =>
  top < window.innerHeight && top + height > 0;

/**
 * Where the grid's cells are, and were before its last render. A render puts
 * each cell in its new place at once; this then glides it there from where
 * it was seen, also when it was still on its way.
 */
export const makeGridGlide = (grid: HTMLElement) => {
  /** Each cell's place in the grid, as if nothing was gliding. */
  let places = new Map<string, Place>();
  /** Where the grid itself was last seen on the screen. */
  let seen = { left: 0, top: 0 };
  const gliding = new Map<Element, Animation>();

  /** How far a cell still is from its place. */
  const offsetOf = (cell: Element) => {
    if (gliding.get(cell)?.playState !== "running") {
      return { x: 0, y: 0 };
    }
    const [x = 0, y = 0] = getComputedStyle(cell)
      .translate.split(" ")
      .map((part) => Number.parseFloat(part) || 0);
    return { x, y };
  };

  const see = () => {
    const { left, top } = grid.getBoundingClientRect();
    seen = { left, top };
  };

  const glide = (cell: Element, from: Keyframe) => {
    const before = gliding.get(cell);
    // One still fading in goes on from there.
    const start =
      before?.playState === "running"
        ? { opacity: getComputedStyle(cell).opacity, ...from }
        : from;
    const animation = cell.animate([start, {}], GLIDE);
    before?.cancel();
    gliding.set(cell, animation);
    animation.onfinish = () => {
      if (gliding.get(cell) === animation) {
        gliding.delete(cell);
      }
    };
  };

  return {
    /** Notes where the grid is on the screen now. */
    see,

    /** A cell's top on the screen when last seen, if any of it showed. */
    topOf: (key: string): number | null => {
      const place = places.get(key);
      const top = place && seen.top + place.top;
      return top !== undefined && onScreen(top, place?.height ?? 0)
        ? top
        : null;
    },

    /** The highest cell that showed whole, else any that showed. */
    firstSeen: (): string | null => {
      let first: { key: string; top: number } | null = null;
      for (const [key, { height, top: placed }] of places) {
        const top = seen.top + placed;
        if (
          onScreen(top, height) &&
          (!first || (top >= 0 && (first.top < 0 || top < first.top)))
        ) {
          first = { key, top };
        }
      }
      return first?.key ?? null;
    },

    /**
     * Follows a render. `hold` is the cell that keeps its height on the
     * screen: the page scrolls by as much as the cell moved. `moved` says the
     * grid itself changed place too, as it does with its width.
     */
    settle: ({
      animate,
      hold,
      moved,
    }: {
      animate: boolean;
      hold: string | null;
      moved: boolean;
    }) => {
      const shown = [...grid.children].filter(
        (cell) => !cell.classList.contains(UNMEASURED)
      );
      const cells = shown.map((cell) => ({
        cell,
        key: cell.getAttribute(KEY_ATTRIBUTE) ?? "",
        offset: offsetOf(cell),
        rect: cell.getBoundingClientRect(),
      }));
      const box = grid.getBoundingClientRect();
      const next = new Map<string, Place>(
        cells.map(({ key, offset, rect }) => [
          key,
          {
            height: rect.height,
            left: rect.left - offset.x - box.left,
            top: rect.top - offset.y - box.top,
          },
        ])
      );
      const from = moved ? seen : { left: box.left, top: box.top };
      const was = hold === null ? undefined : places.get(hold);
      const now = hold === null ? undefined : next.get(hold);
      if (was && now) {
        const by = box.top + now.top - (from.top + was.top);
        if (Math.abs(by) >= 1) {
          window.scrollBy({ behavior: "instant", top: by });
        }
      }
      see();
      if (animate && !prefersReducedMotion()) {
        for (const { cell, key, offset } of cells) {
          const before = places.get(key);
          const place = next.get(key);
          if (!(place && onScreen(seen.top + place.top, place.height))) {
            continue;
          }
          if (before && onScreen(from.top + before.top, before.height)) {
            const x = from.left + before.left + offset.x;
            const y = from.top + before.top + offset.y;
            const dx = x - seen.left - place.left;
            const dy = y - seen.top - place.top;
            const still =
              Math.abs(dx - offset.x) < 1 && Math.abs(dy - offset.y) < 1;
            if (!still) {
              glide(cell, { translate: `${dx}px ${dy}px` });
            }
          } else if (places.size > 0 && moved) {
            // It comes from off the screen: a long flight would only distract.
            glide(cell, { opacity: 0 });
          }
        }
      }
      places = next;
    },

    /** Another list: its cards have no place to come from. */
    reset: () => {
      places = new Map();
    },
  };
};
