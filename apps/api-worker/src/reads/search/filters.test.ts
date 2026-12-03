import { beforeAll, describe, expect, test } from "bun:test";
import { SEARCH_MAX_VISUAL_FILTERS_PER_DIMENSION } from "@teak/convex/shared/search/constants";
import { doc, scenario, TEAK_USER } from "../../test/vaultScenario";
import type { ReadContext } from "../context";
import { findVisualMatches, normalizeVisualFilterArgs } from "./filters";

// The visual-filter scan (`card/visualFilters.ts` on Convex): each type that
// can match is read in date order, at most 1,000 rows of it, hidden cards
// are dropped after they count, and the matches merge by saved date.

let ctx: Pick<ReadContext, "vault">;

const image = (savedAt: number, fields: Record<string, unknown> = {}) =>
  doc("cards", {
    userId: TEAK_USER,
    type: "image",
    content: "",
    createdAt: savedAt,
    savedAt,
    updatedAt: savedAt,
    ...fields,
  });

const oldRed = image(1000, { colorHues: ["red"] });
const redPalette = image(2000, { type: "palette", colorHues: ["red"] });
const hiddenRed = image(3000, { colorHues: ["red"], isHidden: true });
const blue = image(4000, { colorHues: ["blue"] });
const newRed = image(5000, { colorHues: ["red"] });
// 1,000 newer images that don't match fill the newest-first scan of images.
const filler = Array.from({ length: 1000 }, (_, index) =>
  image(10_000 + index, { colorHues: ["green"] })
);

beforeAll(async () => {
  const world = await scenario();
  await world.put("cards", [
    oldRed,
    redPalette,
    hiddenRed,
    blue,
    newRed,
    ...filler,
  ]);
  ctx = { vault: world.stores.vault };
});

const red = normalizeVisualFilterArgs({ hueFilters: ["red"] });
const ids = (cards: { _id: string }[]) => cards.map((card) => card._id);

describe("findVisualMatches", () => {
  test("stops each type's scan at 1,000 rows, in the sort's order", () => {
    // Newest first, the images' scan ends in the filler: only the palette.
    expect(
      ids(findVisualMatches(ctx, { visualFilters: red, limit: 10 }))
    ).toEqual(ids([redPalette]));
    // Oldest first reaches the red images before the filler.
    expect(
      ids(
        findVisualMatches(ctx, {
          visualFilters: red,
          limit: 10,
          sort: "oldest",
        })
      )
    ).toEqual(ids([oldRed, redPalette, newRed]));
  });

  test("drops hidden cards and keeps the saved-date range", () => {
    expect(
      ids(
        findVisualMatches(ctx, {
          visualFilters: red,
          limit: 10,
          sort: "oldest",
          createdAtRange: { start: 1500, end: 6000 },
        })
      )
    ).toEqual(ids([redPalette, newRed]));
  });
});

describe("normalizeVisualFilterArgs", () => {
  test("refuses an invalid hex and keeps 24 values a dimension", () => {
    expect(() => normalizeVisualFilterArgs({ hexFilters: ["#zzz"] })).toThrow(
      "Invalid hexFilters"
    );
    const hexes = Array.from(
      { length: 30 },
      (_, index) => `#${index.toString(16).padStart(6, "0")}`
    );
    const state = normalizeVisualFilterArgs({ hexFilters: hexes });
    expect(state.hexFilters).toHaveLength(
      SEARCH_MAX_VISUAL_FILTERS_PER_DIMENSION
    );
    expect(state.hasVisualFilters).toBe(true);
    expect(normalizeVisualFilterArgs({}).hasVisualFilters).toBe(false);
  });
});
