import { describe, expect, test } from "bun:test";
import {
  type ActionCard,
  cardActionForKey,
  selectionShortcut,
} from "../cardActions";

describe("cardActionForKey", () => {
  test.each([
    ["f", "favorite"],
    ["p", "pin"],
    ["t", "addTags"],
    ["e", "archive"],
    ["Delete", "moveToTrash"],
    ["d", "done"],
    ["c", "copy"],
  ] as const)("in the open card, %p runs %p", (key, action) => {
    expect(
      cardActionForKey(
        key,
        "dialog",
        { type: "link", url: "https://example.com" },
        false
      )
    ).toBe(action);
  });

  test("Delete deletes a card in Trash forever, from the grid only", () => {
    const inTrash: ActionCard = { isDeleted: true };
    expect(cardActionForKey("Delete", "grid", inTrash, false)).toBe(
      "deleteForever"
    );
    expect(cardActionForKey("Delete", "dialog", inTrash, false)).toBeNull();
  });

  test("nothing in Archive or Trash can be pinned", () => {
    expect(cardActionForKey("p", "grid", { isArchived: true }, false)).toBe(
      null
    );
    expect(cardActionForKey("p", "dialog", { isDeleted: true }, false)).toBe(
      null
    );
  });

  test("only a link can be marked done", () => {
    expect(cardActionForKey("d", "dialog", { type: "text" }, false)).toBe(null);
  });
});

describe("selectionShortcut", () => {
  const library = {
    allSelectedFavorited: false,
    view: "library" as const,
  };

  test.each([
    ["favorite", "F"],
    ["addTags", "T"],
    ["archive", "E"],
    ["delete", "⌫"],
  ] as const)("names the key for %p", (action, label) => {
    expect(selectionShortcut(action, library, true)?.label).toBe(label);
  });

  test("puts F on the action it does now", () => {
    expect(selectionShortcut("unfavorite", library, true)).toBeUndefined();
    const favorites = { ...library, allSelectedFavorited: true };
    expect(selectionShortcut("unfavorite", favorites, true)?.label).toBe("F");
    expect(selectionShortcut("favorite", favorites, true)).toBeUndefined();
  });

  test("gives E to Unarchive in the Archive", () => {
    const archive = { ...library, view: "archive" as const };
    expect(selectionShortcut("unarchive", archive, true)?.label).toBe("E");
  });

  test("gives Delete to Delete forever in Trash", () => {
    const trash = { ...library, view: "trash" as const };
    expect(selectionShortcut("deleteForever", trash, true)?.label).toBe("⌫");
  });

  test.each([
    ["restore", { ...library, view: "trash" as const }],
    ["removeTags", library],
  ] as const)("gives %p no key", (action, context) => {
    expect(selectionShortcut(action, context, true)).toBeUndefined();
  });
});
