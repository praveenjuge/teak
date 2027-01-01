import { afterAll, afterEach, expect } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { makeAppStore } from "../appQueryClient";
import { clearLibrarySnapshot, keepLibrarySnapshot } from "../librarySnapshot";
import { cardQueries } from "../queries/cards";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
afterAll(() => GlobalRegistrator.unregister());

const KEY = "teak:library-snapshot:v1";
const home = cardQueries.search({ excludePinned: true });
const page = { items: [], pageInfo: { hasMore: false, nextCursor: null } };
const seedSnapshot = (updatedAt: number) =>
  localStorage.setItem(
    KEY,
    JSON.stringify({
      owner: "owner-a",
      pages: [{ folder: null, page, updatedAt }],
    })
  );

afterEach(() => Effect.runPromise(clearLibrarySnapshot));

it.live("restores the first page to the active account's library store", () =>
  Effect.gen(function* () {
    seedSnapshot(Date.now());
    const store = yield* makeAppStore();
    yield* keepLibrarySnapshot(store, "owner-a");
    expect(store.getQueryData(home.queryKey)).toEqual({
      pages: [page],
      pageParams: [home.initialPageParam],
    });
  })
);

it.live(
  "discarding a different account's snapshot prevents reopening it later",
  () =>
    Effect.gen(function* () {
      seedSnapshot(Date.now());
      const store = yield* makeAppStore();
      yield* Effect.scoped(keepLibrarySnapshot(store, "owner-b"));
      yield* Effect.scoped(keepLibrarySnapshot(store, "owner-a"));
      expect(store.getQueryData(home.queryKey)).toBeUndefined();
    })
);

it.live("an expired library snapshot never fills the grid", () =>
  Effect.gen(function* () {
    seedSnapshot(Date.now() - 60 * 60_000);
    const store = yield* makeAppStore();
    yield* keepLibrarySnapshot(store, "owner-a");
    expect(store.getQueryData(home.queryKey)).toBeUndefined();
  })
);

it.live(
  "keeps the first page a read answers with, once the browser is idle",
  () =>
    Effect.gen(function* () {
      const store = yield* makeAppStore();
      yield* keepLibrarySnapshot(store, "owner-a");
      yield* store.prefetch({ ...home, queryFn: () => Effect.succeed(page) });
      yield* Effect.sleep(300);
      expect(JSON.parse(localStorage.getItem(KEY) ?? "null")).toMatchObject({
        owner: "owner-a",
        pages: [{ folder: null, page }],
      });
    })
);

it.live("keeps the words a note's tile shows, tasks and all", () =>
  Effect.gen(function* () {
    const tileText = {
      rows: [{ checked: false, line: 2, text: "Milk" }],
      title: "Shopping",
    };
    const note = {
      aiTags: [],
      appUrl: "https://teakvault.com/app/?card=note",
      createdAt: 1,
      id: "note",
      isArchived: false,
      isFavorited: false,
      tags: [],
      tileText,
      title: "Shopping",
      type: "text",
      updatedAt: 1,
    };
    const store = yield* makeAppStore();
    yield* keepLibrarySnapshot(store, "owner-a");
    yield* store.prefetch({
      ...home,
      queryFn: () => Effect.succeed({ ...page, items: [note] }),
    });
    yield* Effect.sleep(300);

    const reopened = yield* makeAppStore();
    yield* keepLibrarySnapshot(reopened, "owner-a");
    expect(reopened.getQueryData(home.queryKey)).toMatchObject({
      pages: [{ items: [{ id: "note", tileText }] }],
    });
  })
);
