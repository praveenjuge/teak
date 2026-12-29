import { expect, test } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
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
  store.observe(entry);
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

/** A write from its start to what follows from it. */
const write = (
  store: AppStore,
  invalidates: unknown,
  variables: unknown,
  outcome: { failed?: boolean; result?: unknown } = {}
) => {
  const meta = { invalidates };
  store.writeStarted(meta, variables);
  return Effect.andThen(
    store.writeSettled(meta, { ...outcome, variables }),
    Effect.sleep(20)
  );
};

it.live(
  "a favorite reads again only the list the card enters and the reads keyed by it",
  () =>
    Effect.gen(function* () {
      const store = yield* makeAppStore({ retry: false });
      const a = card({ id: "a" });
      const grid = shown(store, library(), pages(a, card({ id: "b" })));
      const favorites = shown(store, library({ favorited: true }), pages());
      const archive = shown(store, library({ archived: "only" }), pages());
      const hidden = shown(store, ["app", "getHiddenCards", {}], { hidden: 0 });
      const tags = shown(store, ["app", "getTagSummary", {}], { summary: [] });

      yield* write(store, favorite, { cardId: "a", value: true });

      expect(grid.reads).toBe(0);
      expect(archive.reads).toBe(0);
      expect(tags.reads).toBe(0);
      expect(favorites.reads).toBe(1);
      expect(hidden.reads).toBe(1);
    })
);

it.live(
  "the server's answer patches the card, keeping a same-file picture link",
  () =>
    Effect.gen(function* () {
      const store = yield* makeAppStore({ retry: false });
      const a = card({ id: "a", thumbnailUrl: "https://f/a.jpg?sig=1" });
      shown(store, library(), pages(a));
      yield* write(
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
      const item = (store.getQueryData(library()) as ReturnType<typeof pages>)
        .pages[0].items[0];
      expect(item.title).toBe("Named by the server");
      expect(item.isFavorited).toBe(true);
      expect(item.updatedAt).toBe(5);
      expect(item.thumbnailUrl).toBe("https://f/a.jpg?sig=1");
      expect("notes" in item).toBe(false);
    })
);

it.live(
  "a list whose order the change moves, and a text search, read again",
  () =>
    Effect.gen(function* () {
      const store = yield* makeAppStore({ retry: false });
      const a = card({ id: "a" });
      const updated = shown(store, library({ sort: "updated" }), pages(a));
      const newest = shown(store, library({ sort: "newest" }), pages(a));
      const search = shown(store, library({ q: "cats" }), pages());
      yield* write(store, favorite, { cardId: "a", value: true });
      expect(updated.reads).toBe(1);
      expect(newest.reads).toBe(0);
      expect(search.reads).toBe(1);
    })
);

it.live("a failed write reads the card lists again", () =>
  Effect.gen(function* () {
    const store = yield* makeAppStore({ retry: false });
    const grid = shown(store, library(), pages(card({ id: "a" })));
    yield* write(
      store,
      favorite,
      { cardId: "a", value: true },
      { failed: true }
    );
    expect(grid.reads).toBe(1);
  })
);

it.live(
  "a trashed card reads the trash list it enters, not the grid it left",
  () =>
    Effect.gen(function* () {
      const store = yield* makeAppStore({ retry: false });
      const trashWrite = cardWrite(({ cardId }: { cardId: string }) => ({
        cardIds: [cardId],
        edit: (current) => ({ ...current, isDeleted: true }),
        keys: [ReadKey.trash],
      }));
      const grid = shown(store, library(), pages(card({ id: "a" })));
      const trash = shown(store, library({ trashed: true }), pages());
      const count = shown(store, ["app", "getTrashCount", {}], { count: 0 });
      yield* write(store, trashWrite, { cardId: "a" });
      expect(grid.reads).toBe(0);
      expect(trash.reads).toBe(1);
      expect(count.reads).toBe(1);
    })
);

/** One card's read, answered when the test says. */
const slowCard = (store: AppStore) => {
  const answers: ((value: ClientCard) => void)[] = [];
  const queryKey = ["app", "getCard", { params: { cardId: "a" } }];
  const options = {
    ...queryOptions({
      queryKey,
      queryFn: () =>
        Effect.promise<ClientCard>(
          (_signal) => new Promise((resolve) => answers.push(resolve))
        ),
    }),
    staleTimeMs: 0,
  };
  return {
    answers,
    content: () =>
      (store.getQueryData(queryKey) as ClientCard | undefined)?.content,
    observe: () => store.observe(store.entry(queryKey, options)),
    queryKey,
  };
};

it.live("a read asked for before a save can't put the old text back", () =>
  Effect.gen(function* () {
    const store = yield* makeAppStore({ retry: false });
    const old = card({ content: "old", id: "a" });
    const saved = card({ content: "new", id: "a", updatedAt: 2 });
    const open = slowCard(store);
    store.setQueryData(open.queryKey, old);
    open.observe();
    yield* Effect.sleep(5);
    expect(open.answers.length).toBe(1);

    yield* write(
      store,
      favorite,
      { cardId: "a", value: false },
      { result: saved }
    );
    expect(open.content()).toBe("new");
    open.answers[0]?.(old);
    yield* Effect.sleep(5);
    expect(open.content()).toBe("new");
    expect(open.answers.length).toBe(2);
    open.answers[1]?.({ ...saved, content: "newest" });
    yield* Effect.sleep(5);
    expect(open.content()).toBe("newest");
    expect(open.answers.length).toBe(2);
  })
);

it.live(
  "a card opened from the grid waits for a first read from after its save",
  () =>
    Effect.gen(function* () {
      const store = yield* makeAppStore({ retry: false });
      const open = slowCard(store);
      open.observe();
      yield* Effect.sleep(5);
      yield* write(store, favorite, { cardId: "a", value: true });
      open.answers[0]?.(card({ content: "old", id: "a" }));
      yield* Effect.sleep(5);
      expect(open.content()).toBeUndefined();
      open.answers[1]?.(card({ content: "new", id: "a" }));
      yield* Effect.sleep(5);
      expect(open.content()).toBe("new");
    })
);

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

it.effect(
  "a new card takes its placeholder's place, and only an out-of-order list reads again",
  () =>
    Effect.gen(function* () {
      const store = yield* makeAppStore({ retry: false });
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
    })
);

it.effect("a new card the list already holds just drops its placeholder", () =>
  Effect.gen(function* () {
    const store = yield* makeAppStore({ retry: false });
    const placeholder = "0b6f5a52-6a4d-4c7e-9a43-2f0f3c3f8a12";
    const made = card({ id: "card_new", savedAt: 9 });
    const newest = library();
    shown(store, newest, pages(card({ id: placeholder, savedAt: 9 }), made));

    showNewCard(store, made, placeholder);

    const ids = (
      store.getQueryData(newest) as ReturnType<typeof pages>
    ).pages[0]?.items.map((item) => item.id);
    expect(ids).toEqual(["card_new"]);
  })
);
