import { describe, expect, test } from "bun:test";
import type { CardType } from "@teak/shared/constants";
import { priorityCardIds } from "../gridPriority";

const cards = (types: CardType[]) =>
  types.map((type, index) => ({ id: `c${String(index)}`, type }));

describe("priorityCardIds", () => {
  test("skips notes so the pictures after them load first", () => {
    const grid = cards([
      ...Array.from({ length: 10 }, (): CardType => "text"),
      "link",
      "image",
      "quote",
      "video",
      "document",
      "audio",
    ]);
    expect([...priorityCardIds(grid)]).toEqual(["c10", "c11", "c13", "c14"]);
  });

  test("stops at the count", () => {
    const grid = cards(Array.from({ length: 15 }, (): CardType => "image"));
    expect(priorityCardIds(grid, 3).size).toBe(3);
    expect(priorityCardIds(grid).size).toBe(10);
  });

  test("leaves pictures past the first screen lazy", () => {
    const grid = cards([
      ...Array.from({ length: 20 }, (): CardType => "quote"),
      "image",
    ]);
    expect(priorityCardIds(grid).size).toBe(0);
  });
});
