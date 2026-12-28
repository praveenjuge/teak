import { describe, expect, test } from "bun:test";
import { DEMO_COLUMNS, pickDemoColumns } from "./home-demo-cards";

const ids = (columns: { id: string }[][]) =>
  columns.map((column) => column.map((card) => card.id));

describe("pickDemoColumns", () => {
  test("deals the cards in the given order across the columns", () => {
    const columns = pickDemoColumns(
      ["rams", "harbor", "desk", "inter", "nng"],
      3
    );

    expect(ids(columns)).toEqual([
      ["rams", "inter"],
      ["harbor", "nng"],
      ["desk"],
    ]);
  });

  test("keeps every column within one card of the others", () => {
    const allIds = DEMO_COLUMNS.flat().map((card) => card.id);

    for (let count = 1; count <= allIds.length; count++) {
      const lengths = pickDemoColumns(allIds.slice(0, count)).map(
        (column) => column.length
      );

      expect(Math.max(...lengths) - Math.min(...lengths)).toBeLessThanOrEqual(
        1
      );
      expect(lengths.reduce((sum, length) => sum + length, 0)).toBe(count);
    }
  });

  test("never leaves an empty column when there are fewer cards than columns", () => {
    expect(ids(pickDemoColumns(["rams", "desk"]))).toEqual([
      ["rams"],
      ["desk"],
    ]);
  });

  test("refuses an id that is not a demo card", () => {
    expect(() => pickDemoColumns(["rams", "no-such-card"])).toThrow(
      "Unknown demo card id: no-such-card"
    );
  });
});

// The app sets its sidebar, search and grid at 13px (`one-size`), and so does
// the demo of them: only the open card has other sizes.
test("the demo's sidebar, search and grid set no text size of their own", async () => {
  const demo = await Bun.file(
    `${import.meta.dir}/../components/HomeAppDemo.astro`
  ).text();
  const library = demo.slice(0, demo.indexOf('class="demo-panel"'));

  expect(library).toContain("data-demo-grid");
  expect(
    library.match(
      /\btext-(?:xs|sm|base|\d?[lx]+|\[[\d.]+(?:px|rem)\])(?![\w-])/g
    )
  ).toBeNull();
  expect(demo).toMatch(/\.demo-viewport \{[^}]*font-size: 13px;/);
});
