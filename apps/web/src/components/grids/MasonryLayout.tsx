import { Effect } from "effect";
import { type ReactNode, useMemo, useRef, useState } from "react";
import { GridTileWidth } from "@/components/media/gridTileWidth";
import {
  inNextFrame,
  listen,
  observeResize,
  useElementScope,
  useScopedLayout,
} from "@/lib/scoped";
import {
  columnsForWidth,
  GRID_COLUMNS_TEMPLATE,
  GRID_GUTTER,
} from "./gridColumns";
import {
  columnWidthOf,
  keysInWindow,
  planMasonry,
  windowAround,
} from "./masonryWindow";

interface Frame {
  readonly rtl: boolean;
  readonly viewport: number;
  readonly width: number;
  /** The window to render, in the grid's own pixels. */
  readonly window: { from: number; to: number };
}

const sameFrame = (a: Frame | null, b: Frame) =>
  a !== null &&
  a.width === b.width &&
  a.rtl === b.rtl &&
  a.viewport === b.viewport &&
  a.window.from === b.window.from &&
  a.window.to === b.window.to;

const frameOf = (grid: HTMLElement): Frame => {
  const box = grid.getBoundingClientRect();
  const viewport = window.innerHeight;
  return {
    rtl: getComputedStyle(grid).direction === "rtl",
    viewport,
    width: grid.clientWidth,
    window: windowAround(-box.top, viewport),
  };
};

const KEY_ATTRIBUTE = "data-masonry-key";

interface Heights {
  readonly byKey: ReadonlyMap<string, number>;
  /** The column width they were measured at. */
  readonly width: number;
}

const NO_HEIGHTS: Heights = { byKey: new Map(), width: 0 };

/**
 * Records the heights of `cells` as rendered `width` wide into `latest`,
 * and hands a changed set to `publish`.
 */
const remember = (
  latest: { current: Heights },
  publish: (heights: Heights) => void,
  cells: Iterable<Element>,
  width: number
) => {
  const held = latest.current.width === width ? latest.current.byKey : null;
  let next: Map<string, number> | null = held ? null : new Map();
  for (const cell of cells) {
    const key = cell.getAttribute(KEY_ATTRIBUTE);
    const height = cell.getBoundingClientRect().height;
    if (key === null || height <= 0 || (next ?? held)?.get(key) === height) {
      continue;
    }
    next ??= new Map(held);
    next.set(key, height);
  }
  if (next) {
    latest.current = { byKey: next, width };
    publish(latest.current);
  }
};

/**
 * A masonry grid that renders only the cards near the screen. Each card
 * goes under the shortest column, at the height it measured when it last
 * rendered; one that hasn't rendered yet counts as square until it does.
 * The grid keeps the full height, so the page scrolls as if every card were
 * there, and the cards in `keep` (the focused one, the tab stop) stay
 * rendered wherever they are.
 *
 * Before the page has a width (the server render and the first paint) the
 * cards flow in plain grid rows, all of them, as a page without script
 * would show them.
 */
export function MasonryLayout<Item extends { key: string }>({
  items,
  keep,
  renderItem,
  steadyKey,
}: {
  items: readonly Item[];
  keep?: ReadonlySet<string>;
  renderItem: (item: Item) => ReactNode;
  /** An item always placed first, so it keeps its element once placed. */
  steadyKey?: string;
}) {
  const [frame, setFrame] = useState<Frame | null>(null);
  // The cards' measured heights, for one column width: a new width wraps
  // text anew, so they're measured again.
  const [heights, setHeights] = useState<Heights>(NO_HEIGHTS);
  const latest = useRef<Heights>(NO_HEIGHTS);
  const gridElement = useRef<HTMLDivElement | null>(null);
  const cellObserver = useRef<ResizeObserver | null>(null);

  const columns = frame ? columnsForWidth(frame.width) : 0;
  const columnWidth = frame
    ? columnWidthOf(frame.width, columns, GRID_GUTTER)
    : 0;

  const keys = useMemo(() => items.map(({ key }) => key), [items]);
  const plan = useMemo(() => {
    if (!frame) {
      return null;
    }
    const known = heights.width === columnWidth ? heights.byKey : undefined;
    return planMasonry({
      columns,
      estimate: columnWidth,
      gutter: GRID_GUTTER,
      heightOf: (key) => known?.get(key),
      keys,
      rtl: frame.rtl,
      width: frame.width,
    });
  }, [columns, columnWidth, frame, heights, keys]);
  const shown = useMemo(() => {
    if (!(plan && frame)) {
      return null;
    }
    return new Set(
      keysInWindow(
        plan,
        keys,
        frame.window.from,
        frame.window.to,
        keep ?? new Set()
      )
    );
  }, [frame, keep, keys, plan]);

  const gridRef = useElementScope<HTMLDivElement>(
    (grid) =>
      Effect.gen(function* () {
        gridElement.current = grid;
        const update = () => {
          if (grid.clientWidth === 0) {
            return;
          }
          const next = frameOf(grid);
          setFrame((previous) => (sameFrame(previous, next) ? previous : next));
        };
        const inFrame = yield* inNextFrame(update);
        yield* listen(window, "scroll", inFrame, { passive: true });
        yield* listen(window, "resize", inFrame);
        yield* observeResize(grid, inFrame);
        const observer = new ResizeObserver((entries) => {
          const width = latest.current.width;
          if (width > 0) {
            remember(
              latest,
              setHeights,
              entries.map((entry) => entry.target),
              width
            );
          }
        });
        cellObserver.current = observer;
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            observer.disconnect();
            if (cellObserver.current === observer) {
              cellObserver.current = null;
            }
            if (gridElement.current === grid) {
              gridElement.current = null;
            }
          })
        );
        update();
      }),
    []
  );

  // After each render, measure the cards that just rendered, before the
  // browser paints, so a card placed at a guessed height moves at once.
  useScopedLayout(() =>
    Effect.sync(() => {
      const grid = gridElement.current;
      if (!(grid && shown)) {
        return;
      }
      for (const cell of grid.children) {
        cellObserver.current?.observe(cell);
      }
      remember(latest, setHeights, grid.children, columnWidth);
    })
  );

  if (!(plan && frame && shown)) {
    return (
      <div
        className="relative grid auto-rows-max content-start items-start"
        data-item-count={items.length}
        data-slot="masonry-layout"
        ref={gridRef}
        style={{ gap: GRID_GUTTER, gridTemplateColumns: GRID_COLUMNS_TEMPLATE }}
      >
        {items.map((item) => (
          <div data-masonry-key={item.key} key={item.key}>
            {/* The same tree as below, or the composer loses what is typed
                into it, and its focus, once the grid has a width. */}
            <GridTileWidth value={0}>{renderItem(item)}</GridTileWidth>
          </div>
        ))}
      </div>
    );
  }

  return (
    <div
      className="relative overflow-clip [overflow-clip-margin:12px]"
      data-item-count={items.length}
      data-slot="masonry-layout"
      ref={gridRef}
      style={{ height: plan.height }}
    >
      {items.map((item) => {
        const placement = plan.placements.get(item.key);
        if (!(placement && shown.has(item.key))) {
          return null;
        }
        return (
          <div
            className="absolute top-0 left-0"
            data-masonry-key={item.key}
            // Placed cards are new elements: moving the grid-flow ones the
            // server painted would count as a layout shift. The steady item
            // sits first, in the same corner either way, so it keeps its
            // element (and the composer its focus).
            key={item.key === steadyKey ? item.key : `placed:${item.key}`}
            style={{
              transform: `translate(${placement.left}px,${placement.top}px)`,
              width: columnWidth,
            }}
          >
            <GridTileWidth value={columnWidth}>
              {renderItem(item)}
            </GridTileWidth>
          </div>
        );
      })}
    </div>
  );
}
