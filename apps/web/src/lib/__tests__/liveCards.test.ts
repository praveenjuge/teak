import { expect, test } from "bun:test";
import { LibraryChange } from "@teak/api/live";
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
const pages = (...items: unknown[]) => ({
  pageParams: [{ cursor: null, numItems: 50 }],
  pages: [{ items, pageInfo: { hasMore: false, nextCursor: null } }],
});

const setup = async () => {
  const transport = await createAppTransport();
  const { applyLiveChange } = await import("../liveLibrary");
  const { client } = transport;
  const { queryOptions } = await import("../appStore/store");
  const reads: string[] = [];
  const watch = (queryKey: unknown[], data: unknown) => {
    const name = `${queryKey[1]}${JSON.stringify(queryKey[2])}`;
    const options = {
      ...queryOptions({
        queryKey,
        queryFn: () =>
          Effect.sync(() => reads.push(name)).pipe(Effect.as(data)),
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
  ];
  const apply = (fields: Partial<LibraryChange>) =>
    Effect.runPromise(
      applyLiveChange(
        client,
        new LibraryChange({
          cardIds: [],
          resync: false,
          tables: [],
          ...fields,
        }),
        new Set()
      ).pipe(Effect.andThen(Effect.sleep(150)))
    );
  const readsOf = (path: string) =>
    path === "getCard"
      ? transport.requests.filter((request) => request.path === path).length
      : reads.filter((name) => name.startsWith(path)).length;
  return {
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
};

test("an echo of this tab's own write reads the card once and nothing else", async () => {
  const { apply, readsOf, stop, transport } = await setup();
  transport.seed("getCard", row);
  await apply({ cardIds: ["a"] });
  expect(readsOf("getCard")).toBe(1);
  expect(readsOf("listLibraryCards")).toBe(0);
  expect(readsOf("getTagSummary")).toBe(0);
  stop();
});

test("a card favorited elsewhere is patched in and enters the favorites list", async () => {
  const { apply, client, reads, stop, transport } = await setup();
  transport.seed("getCard", { ...row, isFavorited: true, updatedAt: 2 });
  await apply({ cardIds: ["a"] });
  const held = client.getQueryData(grid) as ReturnType<typeof pages>;
  expect((held.pages[0].items[0] as typeof row).isFavorited).toBe(true);
  // The grid it already shows in isn't read; a change made elsewhere may
  // have touched its tags, so the small keyed reads are.
  expect(reads.filter((name) => name.startsWith("listLibraryCards"))).toEqual([
    'listLibraryCards{"query":{"favorited":true}}',
  ]);
  expect(reads).toContain("getTagSummary{}");
  stop();
});

test("a tag operation reads only what its table keys", async () => {
  const { apply, readsOf, stop } = await setup();
  await apply({ tables: ["tag_operations"] });
  expect(readsOf("getTagSummary")).toBe(1);
  expect(readsOf("listLibraryCards")).toBe(0);
  stop();
});

test("a card that can't be read reads every list again", async () => {
  const { apply, readsOf, stop, transport } = await setup();
  transport.seed("getCard", new Error("offline"));
  await apply({ cardIds: ["a"] });
  expect(readsOf("listLibraryCards")).toBe(2);
  stop();
});
