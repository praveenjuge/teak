import { expect, test } from "bun:test";
import { LibraryChange } from "@teak/api/live";
import { showsChange } from "../liveLibrary";

const change = (fields: Partial<LibraryChange>) =>
  new LibraryChange({ cardIds: [], resync: false, tables: [], ...fields });

const read = (operation: string, args: unknown = {}) => ({
  queryKey: ["app", operation, args],
  state: { data: undefined, error: null, status: "success" as const },
});

test("a resync reads every app query again", () => {
  const shows = showsChange(change({ resync: true }));
  expect(shows(read("getBilling"))).toBe(true);
  expect(shows(read("getCard", { params: { cardId: "a" } }))).toBe(true);
  expect(shows({ ...read("x"), queryKey: ["other"] })).toBe(false);
});

test("a changed card reads lists and its own reads, not other cards' or the account's", () => {
  const shows = showsChange(change({ cardIds: ["card_1"] }));
  expect(shows(read("listLibraryCards", { query: {} }))).toBe(true);
  expect(shows(read("getTrashCount"))).toBe(true);
  expect(shows(read("getCard", { params: { cardId: "card_1" } }))).toBe(true);
  expect(shows(read("getCard", { params: { cardId: "card_2" } }))).toBe(false);
  expect(
    shows(read("listCardLinkTargets", { query: { id: ["card_9", "card_1"] } }))
  ).toBe(true);
  expect(shows(read("getBilling"))).toBe(false);
});

test("a table change reads only what shows that table", () => {
  const shows = showsChange(change({ tables: ["folders"] }));
  expect(shows(read("listFolders"))).toBe(true);
  expect(shows(read("listLibraryCards"))).toBe(true);
  expect(shows(read("getLatestExport"))).toBe(false);
  expect(shows(read("getCard", { params: { cardId: "card_1" } }))).toBe(false);
});

test("a table the app doesn't know reads everything again", () => {
  const shows = showsChange(change({ tables: ["something_new"] }));
  expect(shows(read("getLatestExport"))).toBe(true);
});

test("recording an open refreshes only recently opened lists, preserving concurrent edits", () => {
  const shows = showsChange(change({ tables: ["card_opens"] }));
  expect(shows(read("listLibraryCards", { query: { sort: "opened" } }))).toBe(
    true
  );
  expect(shows(read("listCards", { query: { sort: "opened" } }))).toBe(true);
  expect(shows(read("listLibraryCards", { query: { sort: "newest" } }))).toBe(
    false
  );
  expect(shows(read("getCard", { params: { cardId: "a" } }))).toBe(false);
  expect(
    showsChange(change({ tables: ["card_opens"], cardIds: ["a"] }))(
      read("getCard", { params: { cardId: "a" } })
    )
  ).toBe(true);
});
