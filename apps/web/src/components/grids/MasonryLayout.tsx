import { type ReactNode, useRef, useState } from "react";
import { resource, useScopedLayout } from "@/lib/scoped";
import {
  columnsForWidth,
  GRID_COLUMNS_TEMPLATE,
  GRID_GUTTER,
} from "./gridColumns";

interface Position {
  column: number;
  top: number;
}

interface Layout {
  columns: number;
  height: number;
  positions: Map<string, Position>;
}

function placeItems(grid: HTMLDivElement, keys: readonly string[]): Layout {
  const columns = columnsForWidth(grid.clientWidth);
  const heights = Array.from({ length: columns }, () => 0);
  const positions = new Map<string, Position>();
  for (const [index, cell] of Array.from(grid.children).entries()) {
    const key = keys[index];
    if (key === undefined) {
      continue;
    }
    const top = Math.min(...heights);
    const column = heights.indexOf(top);
    positions.set(key, { column, top });
    heights[column] = top + cell.getBoundingClientRect().height + GRID_GUTTER;
  }
  return {
    columns,
    height: Math.max(0, Math.max(...heights) - GRID_GUTTER),
    positions,
  };
}

function sameLayout(previous: Layout | null, next: Layout): boolean {
  if (
    !previous ||
    previous.columns !== next.columns ||
    previous.height !== next.height ||
    previous.positions.size !== next.positions.size
  ) {
    return false;
  }
  for (const [key, position] of next.positions) {
    const old = previous.positions.get(key);
    if (old?.column !== position.column || old.top !== position.top) {
      return false;
    }
  }
  return true;
}

/** Uses the same tile elements for the first CSS grid and the measured masonry. */
export function MasonryLayout<Item extends { key: string }>({
  items,
  renderItem,
}: {
  items: readonly Item[];
  renderItem: (item: Item) => ReactNode;
}) {
  const gridRef = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState<Layout | null>(null);
  useScopedLayout(
    () =>
      resource(() => {
        const grid = gridRef.current;
        if (!grid) {
          return;
        }
        const keys = items.map(({ key }) => key);
        const measure = () => {
          if (grid.clientWidth === 0) {
            return;
          }
          const next = placeItems(grid, keys);
          setLayout((previous) =>
            sameLayout(previous, next) ? previous : next
          );
        };
        const observer = new ResizeObserver(measure);
        observer.observe(grid);
        for (const cell of grid.children) {
          observer.observe(cell);
        }
        measure();
        return () => observer.disconnect();
      }),
    [items]
  );

  const stride = layout
    ? `calc((100% + ${GRID_GUTTER}px) / ${layout.columns})`
    : undefined;
  return (
    <div
      className="relative grid items-start"
      data-slot="masonry-layout"
      ref={gridRef}
      style={{
        gap: GRID_GUTTER,
        gridTemplateColumns: GRID_COLUMNS_TEMPLATE,
        height: layout?.height,
      }}
    >
      {items.map((item) => {
        const position = layout?.positions.get(item.key);
        return (
          <div
            key={item.key}
            style={
              position && stride
                ? {
                    insetInlineStart: `calc(${stride} * ${position.column})`,
                    position: "absolute",
                    top: position.top,
                    width: `calc(${stride} - ${GRID_GUTTER}px)`,
                  }
                : undefined
            }
          >
            {renderItem(item)}
          </div>
        );
      })}
    </div>
  );
}
