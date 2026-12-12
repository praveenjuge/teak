import { type ReactNode, useState } from "react";
import { resource, useElementScope } from "@/lib/scoped";
import {
  columnsForWidth,
  GRID_COLUMNS_TEMPLATE,
  GRID_GUTTER,
} from "./gridColumns";

interface Position {
  height: number;
  left: number;
  top: number;
}

interface Layout {
  height: number;
  positions: Map<string, Position>;
}

function placeItems(grid: HTMLDivElement, keys: readonly string[]): Layout {
  const columns = columnsForWidth(grid.clientWidth);
  const heights = Array.from({ length: columns }, () => 0);
  const gridBox = grid.getBoundingClientRect();
  const rtl = getComputedStyle(grid).direction === "rtl";
  const positions = new Map<string, Position>();
  for (const [index, cell] of Array.from(grid.children).entries()) {
    const key = keys[index];
    if (key === undefined) {
      continue;
    }
    const top = Math.min(...heights);
    const column = heights.indexOf(top);
    const height = cell.getBoundingClientRect().height;
    const stride = (gridBox.width + GRID_GUTTER) / columns;
    const left = (rtl ? columns - column - 1 : column) * stride;
    const node = cell as HTMLElement;
    positions.set(key, {
      left: left - node.offsetLeft,
      height,
      top: top - node.offsetTop,
    });
    heights[column] = top + height + GRID_GUTTER;
  }
  return {
    height: Math.max(0, Math.max(...heights) - GRID_GUTTER),
    positions,
  };
}

function sameLayout(previous: Layout | null, next: Layout): boolean {
  if (
    !previous ||
    previous.height !== next.height ||
    previous.positions.size !== next.positions.size
  ) {
    return false;
  }
  for (const [key, position] of next.positions) {
    const old = previous.positions.get(key);
    if (
      old?.left !== position.left ||
      old.top !== position.top ||
      old.height !== position.height
    ) {
      return false;
    }
  }
  return true;
}

/** Uses the same tile elements for the first CSS grid and the measured masonry. */
export function MasonryLayout<Item extends { key: string }>({
  items,
  renderItem,
  windowed,
}: {
  items: readonly Item[];
  windowed: boolean;
  renderItem: (item: Item) => ReactNode;
}) {
  const [layout, setLayout] = useState<Layout | null>(null);
  const gridRef = useElementScope<HTMLDivElement>(
    (grid) =>
      resource(() => {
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

  return (
    <div
      className="relative grid auto-rows-max content-start items-start overflow-clip [overflow-clip-margin:12px]"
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
        // Let the browser skip distant subtrees while preserving their exact
        // scroll space, keyboard targets and accessibility tree.
        const skipOffscreen =
          windowed &&
          item.key !== "add-form" &&
          position &&
          position.height > 0;
        return (
          <div
            className={
              skipOffscreen
                ? "[content-visibility:auto] [overflow-clip-margin:8px] focus-within:[content-visibility:visible]"
                : undefined
            }
            key={item.key}
            style={
              position
                ? {
                    containIntrinsicBlockSize: skipOffscreen
                      ? `auto ${position.height}px`
                      : undefined,
                    transform: `translate(${position.left}px,${position.top}px)`,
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
