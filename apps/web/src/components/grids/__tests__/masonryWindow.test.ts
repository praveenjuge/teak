import { expect, test } from "bun:test";
import {
  columnWidthOf,
  keysInWindow,
  planMasonry,
  windowAround,
} from "../masonryWindow";

const heights: Record<string, number> = { a: 100, b: 50, c: 30, d: 80 };

test("each card goes under the shortest column", () => {
  const plan = planMasonry({
    columns: 2,
    estimate: 10,
    gutter: 16,
    heightOf: (key) => heights[key],
    keys: ["a", "b", "c", "d", "e"],
    width: 216,
  });
  expect(plan.placements.get("a")).toEqual({ height: 100, left: 0, top: 0 });
  expect(plan.placements.get("b")).toEqual({ height: 50, left: 116, top: 0 });
  expect(plan.placements.get("c")).toEqual({ height: 30, left: 116, top: 66 });
  expect(plan.placements.get("d")).toEqual({ height: 80, left: 116, top: 112 });
  // Not measured yet: the estimate.
  expect(plan.placements.get("e")).toEqual({ height: 10, left: 0, top: 116 });
  expect(plan.height).toBe(192);
  expect(columnWidthOf(216, 2, 16)).toBe(100);
});

test("right to left fills columns from the right", () => {
  const plan = planMasonry({
    columns: 2,
    estimate: 10,
    gutter: 16,
    heightOf: (key) => heights[key],
    keys: ["a", "b"],
    rtl: true,
    width: 216,
  });
  expect(plan.placements.get("a")?.left).toBe(116);
  expect(plan.placements.get("b")?.left).toBe(0);
});

test("only cards that reach into the window render, plus the kept ones", () => {
  const keys = Array.from({ length: 100 }, (_, index) => `k${index}`);
  const plan = planMasonry({
    columns: 1,
    estimate: 100,
    gutter: 0,
    heightOf: () => undefined,
    keys,
    width: 100,
  });
  expect(keysInWindow(plan, keys, 1000, 1300, new Set(["k99"]))).toEqual([
    "k10",
    "k11",
    "k12",
    "k99",
  ]);
});

test("the window covers a screen either side and moves in half screens", () => {
  expect(windowAround(0, 800)).toEqual({ from: -800, to: 2000 });
  expect(windowAround(399, 800)).toEqual({ from: -800, to: 2000 });
  expect(windowAround(400, 800)).toEqual({ from: -400, to: 2400 });
});

test("a card not measured yet moves none of the others", () => {
  const placed = (keys: string[]) =>
    planMasonry({
      columns: 2,
      estimate: 500,
      gutter: 16,
      heightOf: (key) => heights[key],
      keys,
      width: 216,
    });
  const before = placed(["a", "b", "c", "d"]);
  const after = placed(["new", "a", "b", "c", "d"]);
  expect([...after.unmeasured]).toEqual(["new"]);
  for (const key of ["a", "b", "c", "d"]) {
    expect(after.placements.get(key)).toEqual(before.placements.get(key));
  }
});
