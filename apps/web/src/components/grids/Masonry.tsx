import type { CSSProperties, ReactNode } from "react";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { columnsForWidth } from "./gridColumns";

interface Placement {
  column: number;
  top: number;
}

interface Layout {
  columns: number;
  height: number;
  places: ReadonlyMap<string, Placement>;
}

/**
 * Places each item, in order, at the top of the shortest column (the
 * leftmost one on a tie), so the grid reads left to right, top to bottom.
 */
export const placeItems = (
  keys: readonly string[],
  heights: readonly number[],
  columns: number,
  gutter: number
): Layout => {
  const tops = new Array<number>(columns).fill(0);
  const places = new Map<string, Placement>();
  for (const [index, key] of keys.entries()) {
    const column = tops.indexOf(Math.min(...tops));
    places.set(key, { column, top: tops[column] });
    tops[column] += (heights[index] ?? 0) + gutter;
  }
  return {
    columns,
    height: Math.max(0, Math.max(...tops) - gutter),
    places,
  };
};

const sameLayout = (a: Layout | null, b: Layout) =>
  a !== null &&
  a.columns === b.columns &&
  a.height === b.height &&
  a.places.size === b.places.size &&
  [...b.places].every(([key, place]) => {
    const before = a.places.get(key);
    return before?.column === place.column && before.top === place.top;
  });

/**
 * The card grid's masonry: as many columns as fit (`columnsForWidth`), each
 * item at the top of the shortest one. Items are measured and placed in the
 * browser before the first paint, and again whenever one changes size. Until
 * an item is placed it is laid out but hidden, so nothing shows in a corner
 * and then jumps into place.
 */
export function Masonry<Item extends { key: string }>({
  className,
  gutter,
  items,
  onLayout,
  renderItem,
  style,
}: {
  className?: string;
  gutter: number;
  items: readonly Item[];
  /** Called once every item has its place. */
  onLayout?: () => void;
  renderItem: (item: Item) => ReactNode;
  style?: CSSProperties;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [columns, setColumns] = useState<number | null>(null);
  const [layout, setLayout] = useState<Layout | null>(null);
  const keysRef = useRef<string[]>([]);
  keysRef.current = items.map((item) => item.key);

  const measure = useCallback(() => {
    const container = containerRef.current;
    if (!container) {
      return;
    }
    const fit = columnsForWidth(container.clientWidth);
    if (fit !== columns) {
      // Items take their width from the column count, so they're measured
      // again once they've rendered at the new one.
      setColumns(fit);
      return;
    }
    const heights = Array.from(
      container.children,
      (child) => child.getBoundingClientRect().height
    );
    const next = placeItems(keysRef.current, heights, fit, gutter);
    setLayout((current) => (sameLayout(current, next) ? current : next));
  }, [columns, gutter]);

  const measureRef = useRef(measure);
  measureRef.current = measure;
  const observerRef = useRef<ResizeObserver | null>(null);
  const observedRef = useRef(new Set<Element>());
  useLayoutEffect(() => {
    // Synchronously, so a resize or an image loading never paints a frame
    // with items hidden while they're measured again.
    const observer = new ResizeObserver(() => flushSync(measureRef.current));
    const observed = observedRef.current;
    observerRef.current = observer;
    return () => {
      observer.disconnect();
      observed.clear();
    };
  }, []);

  // Layout effects run before the browser paints, and an update they make
  // renders again before it does, so new items appear already in place.
  useLayoutEffect(() => {
    measure();
    const container = containerRef.current;
    const observer = observerRef.current;
    if (!(container && observer)) {
      return;
    }
    const current = new Set<Element>([container, ...container.children]);
    for (const element of observedRef.current) {
      if (!current.has(element)) {
        observer.unobserve(element);
        observedRef.current.delete(element);
      }
    }
    for (const element of current) {
      if (!observedRef.current.has(element)) {
        observer.observe(element);
        observedRef.current.add(element);
      }
    }
  });

  const current = layout?.columns === columns ? layout : null;
  const placed =
    columns !== null &&
    current !== null &&
    items.every((item) => current.places.has(item.key));

  const onLayoutRef = useRef(onLayout);
  onLayoutRef.current = onLayout;
  useLayoutEffect(() => {
    if (placed) {
      onLayoutRef.current?.();
    }
  }, [placed]);

  const width =
    columns === null
      ? undefined
      : `calc((100% - ${(columns - 1) * gutter}px) / ${columns})`;
  return (
    <div
      className={className}
      ref={containerRef}
      style={{ height: current?.height, position: "relative", ...style }}
    >
      {items.map((item) => {
        const place = current?.places.get(item.key);
        return (
          <div
            key={item.key}
            style={{
              insetInlineStart: place
                ? `calc((100% + ${gutter}px) / ${columns} * ${place.column})`
                : 0,
              position: "absolute",
              top: place?.top ?? 0,
              visibility: place ? undefined : "hidden",
              width,
            }}
          >
            {renderItem(item)}
          </div>
        );
      })}
    </div>
  );
}
