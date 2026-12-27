/// <reference types="bun" />
import { describe, expect, test } from "bun:test";
import { suggestTags } from "../../lib/suggestTags";

describe("suggestTags", () => {
  const library = Array.from({ length: 2000 }, (_, index) => `tag-${index}`);

  test("offers recent tags, then the library's, at most 8", () => {
    expect(
      suggestTags({
        library,
        query: "",
        recent: ["design", "tag-0"],
        selected: [],
      })
    ).toEqual([
      "design",
      "tag-0",
      "tag-1",
      "tag-2",
      "tag-3",
      "tag-4",
      "tag-5",
      "tag-6",
    ]);
  });

  test("narrows to what's typed and leaves out the card's own tags", () => {
    expect(
      suggestTags({
        library: ["Design systems", "design", "Reading"],
        query: "DES",
        recent: ["designers"],
        selected: ["Design"],
      })
    ).toEqual(["designers", "Design systems"]);
  });

  test("offers nothing when the user has no tags", () => {
    expect(
      suggestTags({ library: [], query: "", recent: [], selected: [] })
    ).toEqual([]);
  });
});
