import { afterAll, afterEach, beforeEach, expect, jest, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { Effect, Fiber } from "effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type { ClientCard } from "@/lib/cardTypes";
import type { SearchUrlState } from "@/lib/searchUrlState";
import type { LibraryInput, LibraryPage } from "..";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const { configureClientTelemetry, resetClientTelemetry } = await import(
  "@teak/shared/clientTelemetry"
);
const { EMPTY_SEARCH_URL_STATE } = await import("@/lib/searchUrlState");
const { makeLibraryPage } = await import("..");
afterAll(() => GlobalRegistrator.unregister());

let transport: Awaited<ReturnType<typeof createAppTransport>>;
const realSetTimeout = globalThis.setTimeout.bind(globalThis);
/** Lets Effects run too: they take turns on a clock the tests don't fake. */
const settle = async () => {
  for (let turn = 0; turn < 3; turn += 1) {
    await new Promise((resolve) => realSetTimeout(resolve, 0));
    await transport.settle();
  }
};
let page: LibraryPage;
let input: LibraryInput;
let switched: string[] = [];
let close: () => void = () => undefined;

const card = (id: string, content: string, more: object = {}) =>
  ({
    aiTags: [],
    content,
    createdAt: 1,
    id,
    isArchived: false,
    isFavorited: false,
    tags: [],
    type: "text",
    updatedAt: 1,
    userId: "user-1",
    ...more,
  }) as unknown as ClientCard;

const move = async (next: Partial<LibraryInput>) => {
  input = { ...input, ...next };
  page.update(input);
  await settle();
};
const open = async (first: Partial<LibraryInput> = {}) => {
  input = {
    selectedCardId: null,
    url: EMPTY_SEARCH_URL_STATE,
    view: "all",
    ...first,
  };
  const { client } = transport;
  page = makeLibraryPage(client, input, () => ({
    navigateView: () => undefined,
    readUrl: () => input.url,
    switchCard: (cardId) => switched.push(cardId),
    writeUrl: (update) => {
      input = { ...input, url: update(input.url) };
      page.update(input);
    },
  }));
  const hide = client.registry.mount(page.viewAtom);
  const running = Effect.runFork(
    Effect.scoped(Effect.andThen(page.run, Effect.never)).pipe(
      Effect.provideService(AtomRegistry.AtomRegistry, client.registry)
    )
  );
  close = () => {
    Effect.runFork(Fiber.interrupt(running));
    hide();
  };
  await settle();
};

const view = () => transport.client.registry.get(page.viewAtom);
const ids = () => view().cards.map(({ id }) => id as string);
const url = (): SearchUrlState => input.url;
const pass = async (ms: number) => {
  jest.advanceTimersByTime(ms);
  await settle();
};
const type = async (words: string) => {
  page.search.type(words);
  await settle();
};
const queryOf = (args: Record<string, unknown>) =>
  (args.query ?? {}) as { cursor?: string; q?: string };
const cardReads = () =>
  transport.requests
    .filter(({ path }) => path === "listLibraryCards")
    .map(({ args }) => queryOf(args));
const answer = async (
  items: ClientCard[],
  { cursor, next, q }: { cursor?: string; next?: string; q?: string } = {}
) => {
  await transport.reply(
    "listLibraryCards",
    { items, pageInfo: { hasMore: Boolean(next), nextCursor: next ?? null } },
    (args) => queryOf(args).q === q && queryOf(args).cursor === cursor
  );
  await settle();
};

beforeEach(async () => {
  jest.useFakeTimers();
  switched = [];
  transport = await createAppTransport();
  transport.onCall(() => Promise.resolve({ outcome: "skipped" }));
  transport.seed("getVaultSetup", { status: "ready", startedAt: null });
  transport.seed("listFolders", { items: [] });
  transport.seed("listCards", { items: [], pageInfo: { hasMore: false } });
  transport.seed("getMe", { data: { id: "user_a", email: "a@example.com" } });
});

afterEach(async () => {
  close();
  await settle();
  resetClientTelemetry();
  jest.useRealTimers();
});

test("waits for typing to pause before the URL and the results take the words", async () => {
  await open();
  for (const words of ["d", "de", "des"]) {
    await type(words);
    await pass(100);
  }
  expect(url().q).toBe("");
  expect(view().search.isSearchPending).toBe(true);

  await pass(99);
  expect(cardReads().some(({ q }) => q)).toBe(false);

  await pass(1);
  expect(url().q).toBe("des");
  expect(cardReads().at(-1)?.q).toBe("des");
  expect(view().search.isSearchPending).toBe(false);
});

test("clears the search at once when the box is emptied", async () => {
  await open();
  await type("design");
  await pass(200);
  expect(url().q).toBe("design");
  await type("");
  expect(url().q).toBe("");
});

test("narrows the cards shown at once while typing pauses", async () => {
  await open();
  await answer([card("a", "design"), card("b", "other")]);
  await type("desi");
  expect(ids()).toEqual(["a"]);
});

test("a URL moved by Back shows its search in the box as chips", async () => {
  await open();
  await type("design");
  await pass(200);
  await move({ url: { ...EMPTY_SEARCH_URL_STATE, q: "kestrel tag:birds" } });
  const { searchState } = view().search;
  expect(searchState.searchQuery).toBe("");
  expect(searchState.keywordTags).toEqual(["kestrel"]);
  expect(searchState.qualifierChips).toEqual(["tag:birds"]);
});

test("a type picked on a card filters, and so does a typed one", async () => {
  await open();
  page.pickType("image");
  expect(url().types).toEqual(["image"]);
  await type("type:link");
  await pass(200);
  expect(url().q).toBe("");
  expect([...url().types].sort()).toEqual(["image", "link"]);
});

test("a tag with spaces and emoji becomes one quoted filter", async () => {
  await open();
  page.pickTag("verify tag 🎉 with spaces");
  expect(url().q).toBe('tag:"verify tag 🎉 with spaces"');
  expect(view().search.searchState.qualifierChips).toHaveLength(1);
});

test("keeps a card found by text inside its file, but narrows the last answer", async () => {
  await open();
  await type("kestrel");
  await pass(200);
  await answer([card("pdf", "supplier-review.pdf", { hasFileText: true })], {
    q: "kestrel",
  });
  expect(ids()).toEqual(["pdf"]);
  await type("kestrel invoice");
  expect(ids()).toEqual([]);
});

test("hides a card the server ranked for only some of the words", async () => {
  await open();
  await type("matrix-17-missing");
  await pass(200);
  await answer([card("note", "matrix-17")], { q: "matrix-17-missing" });
  expect(ids()).toEqual([]);
});

test("reads pages until a card shows, then only when asked", async () => {
  await open();
  await answer([], { next: "2" });
  expect(cardReads().at(-1)?.cursor).toBe("2");
  expect(view().body.empty?._tag).toBe("Loading");

  await answer([card("a", "one")], { cursor: "2", next: "3" });
  expect(ids()).toEqual(["a"]);
  expect(cardReads()).toHaveLength(2);

  // A page asked for that adds nothing asks for the one after it.
  page.loadMore();
  await settle();
  expect(cardReads().at(-1)?.cursor).toBe("3");
  await answer([], { cursor: "3", next: "4" });
  expect(cardReads().at(-1)?.cursor).toBe("4");
  await answer([card("b", "two")], { cursor: "4" });
  expect(ids()).toEqual(["a", "b"]);
  expect(cardReads()).toHaveLength(4);
});

test("cards that can't be read offer another try, reported once", async () => {
  const captured: unknown[] = [];
  configureClientTelemetry({
    captureException: (...args: unknown[]) => captured.push(args),
  } as never);
  await open();
  await transport.reply("listLibraryCards", new Error("Server Error"));
  await settle();
  expect(view().body.empty?._tag).toBe("Failed");
  expect(captured).toHaveLength(1);

  page.retry();
  await settle();
  await answer([card("a", "one")]);
  expect(ids()).toEqual(["a"]);
  expect(view().body.empty?._tag).not.toBe("Failed");
});

test("a next page that can't be read isn't asked for over and over", async () => {
  await open();
  await answer([card("a", "one")], { next: "2" });
  page.loadMore();
  await settle();
  await transport.reply("listLibraryCards", new Error("Server Error"));
  await settle();
  expect(ids()).toEqual(["a"]);
  expect(cardReads()).toHaveLength(2);

  // Scrolling on asks again.
  page.loadMore();
  await settle();
  expect(cardReads()).toHaveLength(3);
  await answer([card("b", "two")], { cursor: "2" });
  expect(ids()).toEqual(["a", "b"]);
});

test("pages that end in one that can't be read offer another try", async () => {
  await open();
  await answer([], { next: "2" });
  await transport.reply("listLibraryCards", new Error("Server Error"));
  await settle();
  expect(cardReads()).toHaveLength(2);
  expect(view().body.empty?._tag).toBe("Failed");
});

test("steps through the cards, from where the last step is going", async () => {
  await open({ selectedCardId: "a" });
  await answer([card("a", "1"), card("b", "2"), card("c", "3")]);
  expect(view().steps).toMatchObject({ next: true, previous: false });
  page.step(1);
  page.step(1);
  expect(switched).toEqual(["b", "c"]);
  await move({ selectedCardId: "c" });
  expect(view().steps).toMatchObject({ next: false, previous: true });
});
