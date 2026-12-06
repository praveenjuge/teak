import { describe, expect, test } from "bun:test";
import { filterPaletteItem } from "../CommandPalette";

describe("filterPaletteItem", () => {
  test("matches a row by its label, never by its id", () => {
    expect(
      filterPaletteItem("folder:k57abc", "k57", ["Reading", "folder"])
    ).toBe(0);
    expect(
      filterPaletteItem("folder:k57abc", "read", ["Reading", "folder"])
    ).toBeGreaterThan(0);
  });

  test("keeps the server's cards, below an exact local match", () => {
    const card = filterPaletteItem("card:c1", "reading", []);
    const exact = filterPaletteItem("folder:f1", "reading", ["Reading"]);
    expect(card).toBeGreaterThan(0);
    expect(exact).toBeGreaterThan(card);
    expect(filterPaletteItem("search-all", "reading", [])).toBeLessThan(card);
  });
});
