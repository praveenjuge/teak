import { expect } from "bun:test";
import { LibraryChange } from "@teak/api/live";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { createAppTransport } from "@/__tests__/helpers/appTransport";

const row = {
  aiTags: [],
  createdAt: 1,
  id: "a",
  isArchived: false,
  isFavorited: false,
  isPinned: false,
  savedAt: 1,
  tags: [],
  title: "A",
  type: "text",
  updatedAt: 1,
};
const grid = ["app", "listLibraryCards", { query: {} }, 50];
const favorites = [
  "app",
  "listLibraryCards",
  { query: { favorited: true } },
  50,
];
const me = ["app", "getMe", {}];
const folders = ["app", "listFolders", {}];
const openFolder = ["app", "getFolder", { params: { folderId: "f1" } }];
const recipes = { cardCount: 1, id: "f1", kind: "manual", name: "Recipes" };
const COUNT_READS = ["getMe", "listFolders", "getFolder"];
const pages = (...items: unknown[]) => ({
  pageParams: [{ cursor: null, numItems: 50 }],
  pages: [{ items, pageInfo: { hasMore: false, nextCursor: null } }],
});

const setup = Effect.fnUntraced(function* () {
  const transport = yield* Effect.promise(() => createAppTransport());
  const { applyLiveChange } = yield* Effect.promise(
    () => import("../liveLibrary")
  );
  const { client } = transport;
  const { queryOptions } = yield* Effect.promise(
    () => import("../appStore/store")
  );
  const reads: string[] = [];
  const answers = { afterMs: 0 };
  const watch = (queryKey: unknown[], data: unknown) => {
    const name = `${queryKey[1]}${JSON.stringify(queryKey[2])}`;
    const options = {
      ...queryOptions({
        queryKey,
        queryFn: () =>
          Effect.sync(() => reads.push(name)).pipe(
            Effect.andThen(Effect.sleep(answers.afterMs)),
            Effect.as(data)
          ),
      }),
      staleTimeMs: 60_000,
    };
    client.setQueryData(queryKey, data);
    return client.observe(client.entry(queryKey, options));
  };
  const stops = [
    watch(grid, pages(row)),
    watch(favorites, pages()),
    watch(["app", "getTagSummary", {}], { summary: [] }),
    watch(me, { data: { canCreateCard: true, cardCount: 1, cardLimit: 2 } }),
    watch(folders, { items: [recipes] }),
    watch(openFolder, recipes),
  ];
  const apply = (fields: Partial<LibraryChange>) =>
    applyLiveChange(
      client,
      new LibraryChange({
        cardIds: [],
        resync: false,
        tables: [],
        ...fields,
      }),
      new Set()
    ).pipe(Effect.andThen(Effect.sleep(150)));
  const readsOf = (path: string) =>
    path === "getCard"
      ? transport.requests.filter((request) => request.path === path).length
      : reads.filter((name) => name.startsWith(path)).length;
  return {
    answers,
    reads,
    apply,
    client,
    readsOf,
    stop: () => {
      for (const stop of stops) {
        stop();
      }
    },
    transport,
  };
});

it.live(
  "an echo of this tab's own write reads the card once and nothing else",
  () =>
    Effect.gen(function* () {
      const { apply, readsOf, stop, transport } = yield* setup();
      transport.seed("getCard", row);
      yield* apply({ cardIds: ["a"] });
      expect(readsOf("getCard")).toBe(1);
      expect(readsOf("listLibraryCards")).toBe(0);
      expect(readsOf("getTagSummary")).toBe(0);
      stop();
    })
);

it.live(
  "a card favorited elsewhere is patched in and enters the favorites list",
  () =>
    Effect.gen(function* () {
      const { apply, client, reads, stop, transport } = yield* setup();
      transport.seed("getCard", { ...row, isFavorited: true, updatedAt: 2 });
      yield* apply({ cardIds: ["a"] });
      const held = client.getQueryData(grid) as ReturnType<typeof pages>;
      expect((held.pages[0].items[0] as typeof row).isFavorited).toBe(true);
      // The grid it already shows in isn't read; a change made elsewhere may
      // have touched its tags, so the small keyed reads are.
      expect(
        reads.filter((name) => name.startsWith("listLibraryCards"))
      ).toEqual(['listLibraryCards{"query":{"favorited":true}}']);
      expect(reads).toContain("getTagSummary{}");
      stop();
    })
);

it.live("a tag operation reads only what its table keys", () =>
  Effect.gen(function* () {
    const { apply, readsOf, stop } = yield* setup();
    yield* apply({ tables: ["tag_operations"] });
    expect(readsOf("getTagSummary")).toBe(1);
    expect(readsOf("listLibraryCards")).toBe(0);
    stop();
  })
);

it.live("a card that can't be read reads every list again", () =>
  Effect.gen(function* () {
    const { apply, readsOf, stop, transport } = yield* setup();
    transport.seed("getCard", new Error("offline"));
    yield* apply({ cardIds: ["a"] });
    expect(readsOf("listLibraryCards")).toBe(2);
    stop();
  })
);

it.live("a card the change brings along is patched in without a read", () =>
  Effect.gen(function* () {
    const { apply, client, reads, readsOf, stop } = yield* setup();
    yield* apply({
      cardIds: ["a"],
      cards: [{ ...row, isFavorited: true, updatedAt: 2 }],
      deletedIds: [],
    });
    const held = client.getQueryData(grid) as ReturnType<typeof pages>;
    expect((held.pages[0].items[0] as typeof row).isFavorited).toBe(true);
    expect(readsOf("getCard")).toBe(0);
    expect(reads).toContain('listLibraryCards{"query":{"favorited":true}}');
    stop();
  })
);

it.live("a card deleted for good leaves without a read", () =>
  Effect.gen(function* () {
    const { apply, client, readsOf, stop } = yield* setup();
    yield* apply({ cardIds: ["a"], cards: [], deletedIds: ["a"] });
    const held = client.getQueryData(grid) as ReturnType<typeof pages>;
    expect(held.pages[0].items).toEqual([]);
    expect(readsOf("getCard")).toBe(0);
    stop();
  })
);

it.live("a card left out of the change is still read by itself", () =>
  Effect.gen(function* () {
    const { apply, readsOf, stop, transport } = yield* setup();
    transport.seed("getCard", { ...row, id: "b" });
    yield* apply({ cardIds: ["a", "b"], cards: [row], deletedIds: [] });
    expect(readsOf("getCard")).toBe(1);
    stop();
  })
);

it.live("an older copy than the one on screen changes nothing", () =>
  Effect.gen(function* () {
    const { apply, client, reads, stop } = yield* setup();
    yield* apply({
      cardIds: ["a"],
      cardCount: 1,
      cards: [{ ...row, title: "Old", updatedAt: 0 }],
      deletedIds: [],
    });
    const held = client.getQueryData(grid) as ReturnType<typeof pages>;
    expect((held.pages[0].items[0] as typeof row).title).toBe("A");
    expect(reads).toEqual([]);
    stop();
  })
);

it.live("the counts a change brings show without a read", () =>
  Effect.gen(function* () {
    const { apply, client, readsOf, stop } = yield* setup();
    const now = { ...recipes, cardCount: 2, name: "Dinner" };
    yield* apply({
      cardCount: 2,
      cardIds: ["a"],
      cards: [{ ...row, title: "B", updatedAt: 2 }],
      deletedIds: [],
      folders: [now],
      tables: ["folder_cards", "folders"],
    });
    expect(client.getQueryData(me)).toEqual({
      data: { canCreateCard: false, cardCount: 2, cardLimit: 2 },
    });
    expect(client.getQueryData(folders)).toEqual({ items: [now] });
    expect(client.getQueryData(openFolder)).toEqual(now);
    expect(COUNT_READS.map(readsOf)).toEqual([0, 0, 0]);
    stop();
  })
);

it.live("counts a change didn't bring are read, also for an echo", () =>
  Effect.gen(function* () {
    const { apply, readsOf, stop } = yield* setup();
    yield* apply({ cardIds: ["a"], cards: [row], deletedIds: [] });
    expect(COUNT_READS.map(readsOf)).toEqual([1, 1, 1]);
    yield* apply({ tables: ["folders"] });
    expect(COUNT_READS.map(readsOf)).toEqual([1, 2, 2]);
    stop();
  })
);

it.live("an open folder that is gone from the folders is read", () =>
  Effect.gen(function* () {
    const { apply, readsOf, stop } = yield* setup();
    yield* apply({ folders: [], tables: ["folders"] });
    expect(readsOf("getFolder")).toBe(1);
    stop();
  })
);

it.live("a count never replaces what a read under way will answer", () =>
  Effect.gen(function* () {
    const { answers, apply, client, readsOf, stop } = yield* setup();
    answers.afterMs = 50;
    yield* client.refresh({ queryKey: me });
    yield* apply({ cardCount: 2, cardIds: ["a"], cards: [row] });
    expect(readsOf("getMe")).toBe(2);
    stop();
  })
);

it.live("a live change leaves a card pinned offline in the pinned row", () =>
  Effect.gen(function* () {
    const { apply, client, stop } = yield* setup();
    const { addWaitingEdit, dropWaitingEdits, waitingEdits } =
      yield* Effect.promise(() => import("../waitingEdits"));
    const pins = ["app", "listCards", { query: { pinned: true } }];
    client.setQueryData(pins, { items: [{ ...row, isPinned: true }] });
    addWaitingEdit(
      { cardIds: ["a"], edit: (card) => ({ ...card, isPinned: true }) },
      1
    );
    yield* apply({
      cardIds: ["a"],
      cards: [{ ...row, title: "Renamed", updatedAt: 2 }] as never,
    });
    expect(client.getQueryData(pins)).toMatchObject({
      items: [{ isPinned: true, title: "Renamed" }],
    });
    dropWaitingEdits(waitingEdits());
    stop();
  })
);
