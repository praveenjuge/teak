import { describe, expect, test } from "bun:test";
import {
  changeBetween,
  confirmChange,
  unsendFailedChange,
} from "../../lib/draftSync";

const base = { notes: "", tags: ["a"] };

describe("draftSync", () => {
  test("a change carries only what moved, with the tags it added", () => {
    expect(changeBetween("c", base, base)).toBeNull();
    expect(changeBetween("c", { notes: "", tags: ["a", "B"] }, base)).toEqual({
      addedTags: ["B"],
      cardId: "c",
      tags: ["a", "B"],
    });
    expect(changeBetween("c", { notes: "hi", tags: ["a"] }, base)).toEqual({
      cardId: "c",
      notes: "hi",
    });
  });

  test("a confirmed change becomes the saved card", () => {
    expect(confirmChange(base, { cardId: "c", notes: "hi" })).toEqual({
      notes: "hi",
      tags: ["a"],
    });
  });

  test("a failed change is sent again unless a later send moved on", () => {
    const change = { cardId: "c", notes: "hi", tags: ["a", "b"] };
    expect(
      unsendFailedChange({ notes: "hi", tags: ["a", "b"] }, change, base)
    ).toEqual(base);
    expect(
      unsendFailedChange(
        { notes: "newer", tags: ["a", "b", "c"] },
        change,
        base
      )
    ).toEqual({ notes: "newer", tags: ["a", "b", "c"] });
  });
});
