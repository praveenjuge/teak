import { afterAll, afterEach, beforeEach, expect, jest } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect, Fiber } from "effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type { ClientCard } from "@/lib/cardTypes";
import type { SearchUrlState } from "@/lib/searchUrlState";
import type { LibraryInput, LibraryPage } from "..";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const { configureClientTelemetry, resetClientTelemetry } =
  await import("@teak/shared/telemetry/clientTelemetry");
const { EMPTY_SEARCH_URL_STATE } = await import("@/lib/searchUrlState");
const { makeLibraryPage } = await import("..");
afterAll(() => GlobalRegistrator.unregister());

let transport: Awaited<ReturnType<typeof createAppTransport>>;
const realSetTimeout = globalThis.setTimeout.bind(globalThis);
/** Lets Effects run too: they take turns on a clock the tests don't fake. */
const settle = Effect.fnUntraced(function* () {
  for (let turn = 0; turn < 3; turn += 1) {
    yield* Effect.promise(
      () => new Promise((resolve) => realSetTimeout(resolve, 0))
    );
    yield* transport.settle();
  }
});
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

const move = Effect.fnUntraced(function* (next: Partial<LibraryInput>) {
  input = { ...input, ...next };
  page.update(input);
  yield* settle();
});
const open = Effect.fnUntraced(function* (first: Partial<LibraryInput> = {}) {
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
  yield* settle();
});

const view = () => transport.client.registry.get(page.viewAtom);
const ids = () => view().cards.map(({ id }) => id as string);
const url = (): SearchUrlState => input.url;
const pass = Effect.fnUntraced(function* (ms: number) {
  jest.advanceTimersByTime(ms);
  yield* settle();
});
const type = Effect.fnUntraced(function* (words: string) {
  page.search.type(words);
  yield* settle();
});
const queryOf = (args: Record<string, unknown>) =>
  (args.query ?? {}) as { cursor?: string; q?: string };
const cardReads = () =>
  transport.requests
    .filter(({ path }) => path === "listLibraryCards")
    .map(({ args }) => queryOf(args));
const answer = Effect.fnUntraced(function* (
  items: ClientCard[],
  { cursor, next, q }: { cursor?: string; next?: string; q?: string } = {}
) {
  yield* transport.reply(
    "listLibraryCards",
    { items, pageInfo: { hasMore: Boolean(next), nextCursor: next ?? null } },
    (args) => queryOf(args).q === q && queryOf(args).cursor === cursor
  );
  yield* settle();
});

beforeEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      jest.useFakeTimers();
      switched = [];
      transport = yield* Effect.promise(() => createAppTransport());
      transport.onCall(() => Effect.succeed({ outcome: "skipped" }));
      transport.seed("getVaultSetup", { status: "ready", startedAt: null });
      transport.seed("listFolders", { items: [] });
      transport.seed("listCards", { items: [], pageInfo: { hasMore: false } });
      transport.seed("getMe", {
        data: { id: "user_a", email: "a@example.com" },
      });
    })
  )
);

afterEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      close();
      yield* settle();
      resetClientTelemetry();
      jest.useRealTimers();
    })
  )
);

it.live(
  "waits for typing to pause before the URL and the results take the words",
  () =>
    Effect.gen(function* () {
      yield* open();
      for (const words of ["d", "de", "des"]) {
        yield* type(words);
        yield* pass(100);
      }
      expect(url().q).toBe("");
      expect(view().search.isSearchPending).toBe(true);

      yield* pass(99);
      expect(cardReads().some(({ q }) => q)).toBe(false);

      yield* pass(1);
      expect(url().q).toBe("des");
      expect(cardReads().at(-1)?.q).toBe("des");
      expect(view().search.isSearchPending).toBe(false);
    })
);

it.live("clears the search at once when the box is emptied", () =>
  Effect.gen(function* () {
    yield* open();
    yield* type("design");
    yield* pass(200);
    expect(url().q).toBe("design");
    yield* type("");
    expect(url().q).toBe("");
  })
);

it.live("narrows the cards shown at once while typing pauses", () =>
  Effect.gen(function* () {
    yield* open();
    yield* answer([card("a", "design"), card("b", "other")]);
    yield* type("desi");
    expect(ids()).toEqual(["a"]);
  })
);

it.live("a URL moved by Back shows its search in the box as chips", () =>
  Effect.gen(function* () {
    yield* open();
    yield* type("design");
    yield* pass(200);
    yield* move({ url: { ...EMPTY_SEARCH_URL_STATE, q: "kestrel tag:birds" } });
    const { searchState } = view().search;
    expect(searchState.searchQuery).toBe("");
    expect(searchState.keywordTags).toEqual(["kestrel"]);
    expect(searchState.qualifierChips).toEqual(["tag:birds"]);
  })
);

it.live("a type picked on a card filters, and so does a typed one", () =>
  Effect.gen(function* () {
    yield* open();
    page.pickType("image");
    expect(url().types).toEqual(["image"]);
    yield* type("type:link");
    yield* pass(200);
    expect(url().q).toBe("");
    expect([...url().types].sort()).toEqual(["image", "link"]);
  })
);

it.live("a tag with spaces and emoji becomes one quoted filter", () =>
  Effect.gen(function* () {
    yield* open();
    page.pickTag("verify tag 🎉 with spaces");
    expect(url().q).toBe('tag:"verify tag 🎉 with spaces"');
    expect(view().search.searchState.qualifierChips).toHaveLength(1);
  })
);

it.live(
  "keeps a card found by text inside its file, but narrows the last answer",
  () =>
    Effect.gen(function* () {
      yield* open();
      yield* type("kestrel");
      yield* pass(200);
      yield* answer(
        [card("pdf", "supplier-review.pdf", { hasFileText: true })],
        {
          q: "kestrel",
        }
      );
      expect(ids()).toEqual(["pdf"]);
      yield* type("kestrel invoice");
      expect(ids()).toEqual([]);
    })
);

it.live("hides a card the server ranked for only some of the words", () =>
  Effect.gen(function* () {
    yield* open();
    yield* type("matrix-17-missing");
    yield* pass(200);
    yield* answer([card("note", "matrix-17")], { q: "matrix-17-missing" });
    expect(ids()).toEqual([]);
  })
);

it.live("offers a better spelling above cards found by meaning", () =>
  Effect.gen(function* () {
    yield* open();
    yield* type("sourdugh");
    yield* pass(200);
    expect(view().body.suggestion).toBeNull();
    yield* transport.reply(
      "listLibraryCards",
      {
        didYouMean: "sourdough",
        items: [{ ...card("bread", "Rye loaf"), matchedByMeaning: true }],
        pageInfo: { hasMore: false, nextCursor: null },
      },
      (args) => queryOf(args).q === "sourdugh"
    );
    yield* settle();
    expect(ids()).toEqual(["bread"]);
    expect(view().body.suggestion).toBe("sourdough");
    yield* type("rye");
    expect(view().body.suggestion).toBeNull();
  })
);

it.live("reads pages until a card shows, then only when asked", () =>
  Effect.gen(function* () {
    yield* open();
    yield* answer([], { next: "2" });
    expect(cardReads().at(-1)?.cursor).toBe("2");
    expect(view().body.empty?._tag).toBe("Loading");

    yield* answer([card("a", "one")], { cursor: "2", next: "3" });
    expect(ids()).toEqual(["a"]);
    expect(cardReads()).toHaveLength(2);

    // A page asked for that adds nothing asks for the one after it.
    page.loadMore();
    yield* settle();
    expect(cardReads().at(-1)?.cursor).toBe("3");
    yield* answer([], { cursor: "3", next: "4" });
    expect(cardReads().at(-1)?.cursor).toBe("4");
    yield* answer([card("b", "two")], { cursor: "4" });
    expect(ids()).toEqual(["a", "b"]);
    expect(cardReads()).toHaveLength(4);
  })
);

it.live("cards that can't be read offer another try, reported once", () =>
  Effect.gen(function* () {
    const captured: unknown[] = [];
    configureClientTelemetry({
      captureException: (...args: unknown[]) => captured.push(args),
    } as never);
    yield* open();
    yield* transport.reply("listLibraryCards", new Error("Server Error"));
    yield* settle();
    expect(view().body.empty?._tag).toBe("Failed");
    expect(captured).toHaveLength(1);

    page.retry();
    yield* settle();
    yield* answer([card("a", "one")]);
    expect(ids()).toEqual(["a"]);
    expect(view().body.empty?._tag).not.toBe("Failed");
  })
);

it.live("a next page that can't be read isn't asked for over and over", () =>
  Effect.gen(function* () {
    yield* open();
    yield* answer([card("a", "one")], { next: "2" });
    page.loadMore();
    yield* settle();
    yield* transport.reply("listLibraryCards", new Error("Server Error"));
    yield* settle();
    expect(ids()).toEqual(["a"]);
    expect(cardReads()).toHaveLength(2);

    // Scrolling on asks again.
    page.loadMore();
    yield* settle();
    expect(cardReads()).toHaveLength(3);
    yield* answer([card("b", "two")], { cursor: "2" });
    expect(ids()).toEqual(["a", "b"]);
  })
);

it.live("pages that end in one that can't be read offer another try", () =>
  Effect.gen(function* () {
    yield* open();
    yield* answer([], { next: "2" });
    yield* transport.reply("listLibraryCards", new Error("Server Error"));
    yield* settle();
    expect(cardReads()).toHaveLength(2);
    expect(view().body.empty?._tag).toBe("Failed");
  })
);

it.live("reads the cards beside the open one, once it stays open", () =>
  Effect.gen(function* () {
    yield* open({ selectedCardId: "b" });
    yield* answer(
      ["a", "b", "c", "d"].map((id) => card(id, id, { type: "link" }))
    );
    const read = () =>
      transport.requests
        .filter(({ path }) => path === "getCard")
        .map(({ args }) => (args.params as { cardId: string }).cardId);
    yield* pass(50);
    // Rushing on before "b" settles leaves its neighbours alone.
    yield* move({ selectedCardId: "c" });
    expect(read()).toEqual([]);
    yield* pass(250);
    yield* pass(3000);
    expect(read()).toEqual(["d", "b"]);
  })
);

it.live("steps through the cards, from where the last step is going", () =>
  Effect.gen(function* () {
    yield* open({ selectedCardId: "a" });
    yield* answer([card("a", "1"), card("b", "2"), card("c", "3")]);
    expect(view().steps).toMatchObject({ next: true, previous: false });
    page.step(1);
    page.step(1);
    expect(switched).toEqual(["b", "c"]);
    yield* move({ selectedCardId: "c" });
    expect(view().steps).toMatchObject({ next: false, previous: true });
  })
);

const folder = (more: object = {}) => ({
  cardCount: 1,
  color: "blue",
  id: "f1",
  kind: "manual",
  name: "Recipes",
  query: null,
  ...more,
});

it.live("a listed folder asks for its cards before its own read answers", () =>
  Effect.gen(function* () {
    transport.seed("listFolders", { items: [folder()] });
    yield* open({ folderId: "f1" });
    expect(view().folder?.name).toBe("Recipes");
    expect(cardReads()).toEqual([expect.objectContaining({ folder: "f1" })]);

    yield* answer([card("a", "soup")]);
    expect(ids()).toEqual(["a"]);

    yield* transport.reply("getFolder", folder({ name: "Dinner" }));
    yield* settle();
    expect(view().folder?.name).toBe("Dinner");
    expect(cardReads()).toHaveLength(1);
  })
);

it.live("a listed smart folder asks with its search from the start", () =>
  Effect.gen(function* () {
    transport.seed("listFolders", {
      items: [folder({ kind: "smart", query: "type:link" })],
    });
    yield* open({ folderId: "f1" });
    expect(cardReads()).toEqual([
      expect.objectContaining({ folderQuery: "type:link" }),
    ]);
  })
);

it.live("a listed folder still opens when its own read fails", () =>
  Effect.gen(function* () {
    transport.seed("listFolders", { items: [folder()] });
    yield* open({ folderId: "f1" });
    yield* transport.reply("getFolder", new Error("Failed to fetch"));
    yield* settle();
    yield* answer([]);
    expect(view().body.empty._tag).toBe("Folder");
  })
);

it.live("a listed folder that is gone says so", () =>
  Effect.gen(function* () {
    transport.seed("listFolders", { items: [folder()] });
    yield* open({ folderId: "f1" });
    yield* transport.reply("getFolder", null);
    yield* settle();
    expect(view().body.empty._tag).toBe("MissingFolder");
  })
);

it.live("a folder the list doesn't have waits for its own read", () =>
  Effect.gen(function* () {
    yield* open({ folderId: "f1" });
    expect(cardReads()).toEqual([]);
    expect(view().body.empty._tag).toBe("Loading");
    yield* transport.reply("getFolder", folder());
    yield* settle();
    expect(cardReads()).toEqual([expect.objectContaining({ folder: "f1" })]);
  })
);

it.live("adding cards to a listed folder knows it before its read", () =>
  Effect.gen(function* () {
    transport.seed("listFolders", { items: [folder()] });
    yield* open({ addToFolderId: "f1" });
    expect(view().addToFolder).toEqual({ id: "f1", name: "Recipes" });
  })
);
