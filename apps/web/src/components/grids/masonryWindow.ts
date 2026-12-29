/**
 * The arithmetic of the virtual masonry grid (`MasonryLayout`): where each
 * card goes, and which cards are near enough to the screen to render.
 * Nothing here reads the page.
 */

export interface Placement {
  readonly height: number;
  readonly left: number;
  readonly top: number;
}

export interface MasonryPlan {
  /** The grid's full height, cards not rendered included. */
  readonly height: number;
  readonly placements: ReadonlyMap<string, Placement>;
  /** Cards not measured yet, in the places they'd have as squares. */
  readonly unmeasured: ReadonlySet<string>;
}

export interface MasonryInput {
  readonly columns: number;
  /** A card not measured yet counts as this tall. */
  readonly estimate: number;
  readonly gutter: number;
  /** A card's measured height, or undefined before it rendered. */
  readonly heightOf: (key: string) => number | undefined;
  readonly keys: readonly string[];
  readonly rtl?: boolean;
  readonly width: number;
}

export const columnWidthOf = (width: number, columns: number, gutter: number) =>
  Math.max(0, (width + gutter) / columns - gutter);

/**
 * Each card in order, into the shortest column: the masonry layout. Cards not
 * measured yet come after all others, so their guessed heights move none.
 */
export const planMasonry = ({
  columns,
  estimate,
  gutter,
  heightOf,
  keys,
  rtl = false,
  width,
}: MasonryInput): MasonryPlan => {
  const heights = Array.from({ length: columns }, () => 0);
  const stride = (width + gutter) / columns;
  const placements = new Map<string, Placement>();
  const unmeasured = new Set(keys.filter((key) => heightOf(key) === undefined));
  const inOrder =
    unmeasured.size > 0
      ? [...keys.filter((key) => !unmeasured.has(key)), ...unmeasured]
      : keys;
  for (const key of inOrder) {
    let column = 0;
    for (let index = 1; index < columns; index += 1) {
      if ((heights[index] ?? 0) < (heights[column] ?? 0)) {
        column = index;
      }
    }
    const top = heights[column] ?? 0;
    const height = heightOf(key) ?? estimate;
    placements.set(key, {
      height,
      left: (rtl ? columns - column - 1 : column) * stride,
      top,
    });
    heights[column] = top + height + gutter;
  }
  return {
    height: Math.max(0, Math.max(0, ...heights) - gutter),
    placements,
    unmeasured,
  };
};

/**
 * The keys to render: the cards that reach into `[from, to)` (the screen
 * and some way past it, in the grid's own pixels) and those in `keep`, such
 * as the card that has the focus.
 */
export const keysInWindow = (
  plan: MasonryPlan,
  keys: readonly string[],
  from: number,
  to: number,
  keep: ReadonlySet<string>
): string[] =>
  keys.filter((key) => {
    if (keep.has(key)) {
      return true;
    }
    const placement = plan.placements.get(key);
    return (
      placement !== undefined &&
      placement.top < to &&
      placement.top + placement.height > from
    );
  });

/**
 * The part of the grid to render while the page shows `[top, top +
 * viewport)` of it: a screen above and below. It moves in steps of half a
 * screen, so scrolling a little renders nothing new.
 */
export const windowAround = (
  top: number,
  viewport: number
): { from: number; to: number } => {
  const step = Math.max(1, Math.round(viewport / 2));
  const anchor = Math.floor(top / step) * step;
  return { from: anchor - viewport, to: anchor + step + 2 * viewport };
};
