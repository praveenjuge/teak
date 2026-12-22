import { expect, test } from "bun:test";
import { type EmptySource, emptyOf } from "../emptyState";

const results = {
  canSearchEverything: false,
  chips: [],
  hasFilters: false,
  noteText: null,
  query: "zzz",
  suggestion: null,
  todo: false,
};
const source: EmptySource = {
  failed: false,
  folder: undefined,
  hasNoFilters: false,
  hasNoSearchFilters: true,
  hidden: false,
  inFolder: false,
  loading: false,
  results,
  showsArchive: false,
  similar: null,
  vaultLoading: false,
  view: "all",
};
const of = (change: Partial<EmptySource>) => emptyOf({ ...source, ...change });

test("a deleted folder says so even while its cards still load", () => {
  expect(of({ folder: null, inFolder: true, loading: true })).toEqual({
    _tag: "MissingFolder",
  });
});

test("each place without cards says what belongs there", () => {
  const folder = { id: "folder_1", kind: "manual" };
  expect(of({ folder, hidden: true, inFolder: true })).toEqual({
    _tag: "Folder",
    folderId: "folder_1",
    hidden: true,
  });
  expect(of({ folder: { ...folder, kind: "smart" } })._tag).toBe("SmartFolder");
  expect(of({ view: "trash" })).toMatchObject({ _tag: "View", view: "trash" });
  expect(of({ showsArchive: true })).toMatchObject({ view: "archive" });
  expect(of({ hasNoFilters: true })._tag).toBe("Library");
  expect(of({ hasNoFilters: true, vaultLoading: true })._tag).toBe("Loading");
});

test("a search in a folder or view that found nothing says that instead", () => {
  const searching = { hasNoSearchFilters: false };
  expect(of({ ...searching, view: "trash" })).toEqual({
    _tag: "NoResults",
    results,
  });
  expect(
    of({ ...searching, similar: { like: true, outcome: "unavailable" } })
  ).toEqual({ _tag: "Similar", like: true, outcome: "unavailable" });
});

test("cards that couldn't be read say so before anything else", () => {
  expect(of({ failed: true, folder: null, inFolder: true })).toEqual({
    _tag: "Failed",
  });
});
