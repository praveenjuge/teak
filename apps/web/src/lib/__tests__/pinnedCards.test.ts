import { describe, expect, test } from "bun:test";
import { AppError } from "@teak/shared/appError";
import {
  inPinOrder,
  isPinLimitError,
  movedIds,
  restoredPinOrder,
  showsPinnedStrip,
  withPinnedFirst,
} from "../pinnedCards";

const card = (id: string, isPinned?: boolean) => ({
  content: id,
  id,
  isPinned,
});

describe("showsPinnedStrip", () => {
  test("shows on the plain library only", () => {
    const plain = { isFolderView: false, queryArgs: {}, view: "all" as const };
    expect(showsPinnedStrip(plain)).toBe(true);
    expect(showsPinnedStrip({ ...plain, view: "favorites" })).toBe(false);
    expect(showsPinnedStrip({ ...plain, isFolderView: true })).toBe(false);
  });

  test("hides while adding cards to a folder, so pinned cards stay selectable", () => {
    const plain = { isFolderView: false, queryArgs: {}, view: "all" as const };
    expect(showsPinnedStrip({ ...plain, isAddingToFolder: true })).toBe(false);
  });

  test.each([
    { searchQuery: "design" },
    { types: ["link" as const] },
    { tag: "ideas" },
    { hueFilters: ["red" as const] },
    { favoritesOnly: true },
    { showArchivedOnly: true },
    { showTrashOnly: true },
    { sort: "oldest" as const },
    { sort: "shuffle" as const, shuffleSeed: 4 },
    { createdAtRange: { start: 1, end: 2 } },
  ])("hides for a search, filter or other sort: %p", (queryArgs) => {
    expect(
      showsPinnedStrip({ isFolderView: false, queryArgs, view: "all" })
    ).toBe(false);
  });
});

describe("pin order", () => {
  test("a new pin goes first, marked pinned", () => {
    const pinned = [card("a", true), card("b", true)];
    const next = withPinnedFirst(pinned, card("c"));
    expect(next.map((item) => item.id)).toEqual(["c", "a", "b"]);
    expect(next[0]?.isPinned).toBe(true);
    expect(withPinnedFirst([], card("c"))[0]?.isPinned).toBe(true);
  });

  test("pinning a pinned card again doesn't list it twice", () => {
    const pinned = [card("a", true), card("b", true)];
    expect(
      withPinnedFirst(pinned, card("b", true)).map((item) => item.id)
    ).toEqual(["b", "a"]);
  });

  test("a new order follows the ids and drops ids that aren't pinned", () => {
    const pinned = [card("a", true), card("b", true), card("c", true)];
    const next = inPinOrder(pinned, ["c", "a", "zzz", "b"]);
    expect(next.map((item) => item.id)).toEqual(["c", "a", "b"]);
  });

  test("moving a card puts it at the drop position", () => {
    expect(movedIds(["a", "b", "c", "d"], 0, 2)).toEqual(["b", "c", "a", "d"]);
    expect(movedIds(["a", "b", "c", "d"], 3, 0)).toEqual(["d", "a", "b", "c"]);
    expect(movedIds(["a", "b"], 5, 0)).toEqual(["a", "b"]);
  });
});

describe("restoredPinOrder", () => {
  test("puts an archived pin back where it was", () => {
    expect(restoredPinOrder(["a", "c"], ["a", "b", "c"], ["b"])).toEqual([
      "a",
      "b",
      "c",
    ]);
  });

  test("keeps pins made since first", () => {
    expect(restoredPinOrder(["d", "a"], ["a", "b", "c"], ["b", "c"])).toEqual([
      "d",
      "a",
      "b",
      "c",
    ]);
  });

  test("leaves out pins removed since", () => {
    expect(restoredPinOrder(["c"], ["a", "b", "c"], ["b"])).toEqual(["b", "c"]);
  });
});

describe("isPinLimitError", () => {
  test("knows the cap's error by its code", () => {
    expect(isPinLimitError(new AppError({ code: "PIN_LIMIT_REACHED" }))).toBe(
      true
    );
    expect(isPinLimitError(new AppError({ code: "CONFLICT" }))).toBe(false);
    expect(isPinLimitError(new Error("PIN_LIMIT_REACHED"))).toBe(false);
  });
});
