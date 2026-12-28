import { SEARCH_MAX_VISUAL_FILTERS_PER_DIMENSION } from "@teak/shared/search/constants";
import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { normalizeVisualFilterArgs } from "./filters";

describe("normalizeVisualFilterArgs", () => {
  it.live("refuses an invalid hex and keeps 24 values a dimension", () =>
    Effect.gen(function* () {
      expect(() =>
        Effect.runSync(normalizeVisualFilterArgs({ hexFilters: ["#zzz"] }))
      ).toThrow("A color must be a hex color");
      const hexes = Array.from(
        { length: 30 },
        (_, index) => `#${index.toString(16).padStart(6, "0")}`
      );
      const state = yield* normalizeVisualFilterArgs({ hexFilters: hexes });
      expect(state.hexFilters).toHaveLength(
        SEARCH_MAX_VISUAL_FILTERS_PER_DIMENSION
      );
      expect(state.hasVisualFilters).toBe(true);
      expect((yield* normalizeVisualFilterArgs({})).hasVisualFilters).toBe(
        false
      );
    })
  );
});
