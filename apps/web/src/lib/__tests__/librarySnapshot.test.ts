import { afterEach, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { makeAppStore } from "../appQueryClient";
import { clearLibrarySnapshot, keepLibrarySnapshot } from "../librarySnapshot";
import { cardQueries } from "../queries/cards";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}

const home = cardQueries.search({ excludePinned: true });
const page = { items: [], pageInfo: { hasMore: false, nextCursor: null } };
const seedSnapshot = (updatedAt: number) =>
  localStorage.setItem(
    "teak:library-snapshot:v1",
    JSON.stringify({
      owner: "owner-a",
      pages: [{ folder: null, page, updatedAt }],
    })
  );

afterEach(() => {
  clearLibrarySnapshot();
});

test("restores the first page to the active account's library store", () => {
  seedSnapshot(Date.now());
  const store = makeAppStore();
  const cleanup = keepLibrarySnapshot(store, "owner-a");
  expect(store.getQueryData(home.queryKey)).toEqual({
    pages: [page],
    pageParams: [home.initialPageParam],
  });
  cleanup();
  store.dispose();
});

test("discarding a different account's snapshot prevents reopening it later", () => {
  seedSnapshot(Date.now());
  const store = makeAppStore();
  keepLibrarySnapshot(store, "owner-b")();
  keepLibrarySnapshot(store, "owner-a")();
  expect(store.getQueryData(home.queryKey)).toBeUndefined();
  store.dispose();
});

test("an expired library snapshot never fills the grid", () => {
  seedSnapshot(Date.now() - 60 * 60_000);
  const store = makeAppStore();
  keepLibrarySnapshot(store, "owner-a")();
  expect(store.getQueryData(home.queryKey)).toBeUndefined();
  store.dispose();
});
