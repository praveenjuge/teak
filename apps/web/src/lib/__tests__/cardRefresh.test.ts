import { afterEach, expect, test } from "bun:test";
import { Effect } from "effect";
import { makeAppStore } from "../appQueryClient";
import { type AppStore, queryOptions } from "../appStore/store";
import { cardWrite, mergedCard, showNewCard } from "../cardRefresh";
import type { ClientCard } from "../cardTypes";
import { ReadKey } from "../readKeys";

const card = (fields: Partial<ClientCard> & { id: string }): ClientCard =>
  ({
    aiTags: [],
    appUrl: "",
    createdAt: 1,
    isArchived: false,
    isDeleted: false,
    isFavorited: false,
    savedAt: 1,
    tags: [],
    title: fields.id,
    type: "text",
    updatedAt: 1,
    ...fields,
  }) as ClientCard;

const pages = (...items: ClientCard[]) => ({
  pageParams: [{ cursor: null, numItems: 50 }],
  pages: [{ items, pageInfo: { hasMore: false, nextCursor: null } }],
});

let stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops) {
    stop();
  }
  stops = [];
});

/** A read on screen holding `data`, counting how often it reads again. */
const shown = (store: AppStore, queryKey: unknown[], data: unknown) => {
  const counter = { reads: 0 };
  const options = {
    ...queryOptions({
      queryKey,
      queryFn: () =>
        Effect.sync(() => {
          counter.reads += 1;
          return data;
        }),
    }),
    staleTimeMs: 60_000,
  };
  const entry = store.entry(options.queryKey, options);
  store.setQueryData(queryKey, data);
  stops.push(store.observe(entry));
  return counter;
};

const library = (query: Record<string, unknown> = {}) => [
  "app",
  "listLibraryCards",
  { query },
  50,
];

const favorite = cardWrite(
  (
    { cardId, value }: { cardId: string; value: boolean },
    result?: unknown
  ) => ({
    answer: result as ClientCard | undefined,
    cardIds: [cardId],
    edit: (current) => ({ ...current, isFavorited: value }),
    keys: [ReadKey.hidden],
  })
);

const write = (
  store: AppStore,
  invalidates: unknown,
  variables: unknown,
  outcome: { failed?: boolean; result?: unknown } = {}
) => {
  const meta = { invalidates };
  store.mutationStarted(meta, variables);
  store.mutationSettled(meta, { ...outcome, variables });
};

const settle = () => Effect.runPromise(Effect.sleep(20));

test("a favorite reads again only the list the card enters and the reads keyed by it", async () => {
  const store = makeAppStore({ retry: false });
  const a = card({ id: "a" });
  const grid = shown(store, library(), pages(a, card({ id: "b" })));
  const favorites = shown(store, library({ favorited: true }), pages());
  const archive = shown(store, library({ archived: "only" }), pages());
  const hidden = shown(store, ["app", "getHiddenCards", {}], { hidden: 0 });
  const tags = shown(store, ["app", "getTagSummary", {}], { summary: [] });

  write(store, favorite, { cardId: "a", value: true });
  await settle();

  expect(grid.reads).toBe(0);
  expect(archive.reads).toBe(0);
  expect(tags.reads).toBe(0);
  expect(favorites.reads).toBe(1);
  expect(hidden.reads).toBe(1);
  store.dispose();
});

test("the server's answer patches the card, keeping a same-file picture link", async () => {
  const store = makeAppStore({ retry: false });
  const a = card({ id: "a", thumbnailUrl: "https://f/a.jpg?sig=1" });
  shown(store, library(), pages(a));
  write(
    store,
    favorite,
    { cardId: "a", value: true },
    {
      result: card({
        id: "a",
        isFavorited: true,
        notes: "only on one card",
        thumbnailUrl: "https://f/a.jpg?sig=2",
        title: "Named by the server",
        updatedAt: 5,
      }),
    }
  );
  await settle();
  const item = (store.getQueryData(library()) as ReturnType<typeof pages>)
    .pages[0].items[0];
  expect(item.title).toBe("Named by the server");
  expect(item.isFavorited).toBe(true);
  expect(item.updatedAt).toBe(5);
  expect(item.thumbnailUrl).toBe("https://f/a.jpg?sig=1");
  expect("notes" in item).toBe(false);
  store.dispose();
});

test("a list whose order the change moves, and a text search, read again", async () => {
  const store = makeAppStore({ retry: false });
  const a = card({ id: "a" });
  const updated = shown(store, library({ sort: "updated" }), pages(a));
  const newest = shown(store, library({ sort: "newest" }), pages(a));
  const search = shown(store, library({ q: "cats" }), pages());
  write(store, favorite, { cardId: "a", value: true });
  await settle();
  expect(updated.reads).toBe(1);
  expect(newest.reads).toBe(0);
  expect(search.reads).toBe(1);
  store.dispose();
});

test("a failed write reads the card lists again", async () => {
  const store = makeAppStore({ retry: false });
  const grid = shown(store, library(), pages(card({ id: "a" })));
  write(store, favorite, { cardId: "a", value: true }, { failed: true });
  await settle();
  expect(grid.reads).toBe(1);
  store.dispose();
});

test("a trashed card reads the trash list it enters, not the grid it left", async () => {
  const store = makeAppStore({ retry: false });
  const trashWrite = cardWrite(({ cardId }: { cardId: string }) => ({
    cardIds: [cardId],
    edit: (current) => ({ ...current, isDeleted: true }),
    keys: [ReadKey.trash],
  }));
  const grid = shown(store, library(), pages(card({ id: "a" })));
  const trash = shown(store, library({ trashed: true }), pages());
  const count = shown(store, ["app", "getTrashCount", {}], { count: 0 });
  write(store, trashWrite, { cardId: "a" });
  await settle();
  expect(grid.reads).toBe(0);
  expect(trash.reads).toBe(1);
  expect(count.reads).toBe(1);
  store.dispose();
});

test("a long note's server copy stays an excerpt in a list", () => {
  const merged = mergedCard(
    card({ id: "a", content: "short", contentIsExcerpt: true }),
    card({ id: "a", content: "x".repeat(1500) })
  );
  expect(merged.content).toHaveLength(1200);
  expect(merged.contentIsExcerpt).toBe(true);
  const shortNote = mergedCard(
    card({ id: "a", content: "x".repeat(1200), contentIsExcerpt: true }),
    card({ id: "a", content: "now short" })
  );
  expect(shortNote.content).toBe("now short");
  expect("contentIsExcerpt" in shortNote).toBe(false);
});

test("a tile keeps the server's tile text until its words change", () => {
  const tileText = { body: "Oat milk", heading: "Groceries" };
  const held = card({
    id: "a",
    content: "Groceries\nOat milk",
    tileText,
    type: "text",
  });
  const favorited = mergedCard(
    held,
    card({
      id: "a",
      content: "Groceries\nOat milk",
      isFavorited: true,
      type: "text",
    })
  );
  expect(favorited.tileText).toEqual(tileText);
  const edited = mergedCard(
    held,
    card({ id: "a", content: "Groceries\nLemons", type: "text" })
  );
  expect("tileText" in edited).toBe(false);
});

test("a new card takes its placeholder's place, and only an out-of-order list reads again", () => {
  const store = makeAppStore({ retry: false });
  const placeholder = "0b6f5a52-6a4d-4c7e-9a43-2f0f3c3f8a11";
  const old = card({ id: "card_old", savedAt: 1 });
  const newest = library();
  shown(store, newest, pages(card({ id: placeholder, savedAt: 9 }), old));
  const byTitle = library({ sort: "title" });
  shown(store, byTitle, pages(old));

  const made = card({ id: "card_new", savedAt: 9, title: "A new note" });
  const stale = showNewCard(store, made, placeholder);

  const ids = (
    store.getQueryData(newest) as ReturnType<typeof pages>
  ).pages[0]?.items.map((item) => item.id);
  expect(ids).toEqual(["card_new", "card_old"]);
  const query = (queryKey: unknown[]) =>
    ({ queryKey, state: { data: store.getQueryData(queryKey) } }) as never;
  expect(stale(query(newest))).toBe(false);
  expect(stale(query(byTitle))).toBe(true);
});

test("a new card the list already holds just drops its placeholder", () => {
  const store = makeAppStore({ retry: false });
  const placeholder = "0b6f5a52-6a4d-4c7e-9a43-2f0f3c3f8a12";
  const made = card({ id: "card_new", savedAt: 9 });
  const newest = library();
  shown(store, newest, pages(card({ id: placeholder, savedAt: 9 }), made));

  showNewCard(store, made, placeholder);

  const ids = (
    store.getQueryData(newest) as ReturnType<typeof pages>
  ).pages[0]?.items.map((item) => item.id);
  expect(ids).toEqual(["card_new"]);
});
