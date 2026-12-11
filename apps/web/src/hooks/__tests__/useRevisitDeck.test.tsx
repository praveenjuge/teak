import { afterEach, describe, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { Effect } from "effect";
import type { Root } from "react-dom/client";
import type {
  LoadRevisitPage,
  RevisitCard,
  RevisitPage,
} from "../useRevisitDeck";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const card = (id: string): RevisitCard =>
  ({ id, content: id, createdAt: 1, type: "text" }) as RevisitCard;
const ids = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, index) => `${prefix}${index}`);

function fakeView(cardIds: string[], pageSize = 7) {
  const archived = new Set<string>();
  const ordered = (seed: number) =>
    (seed % 2 === 0 ? cardIds : [...cardIds].reverse()).filter(
      (id) => !archived.has(id)
    );
  const loadPage =
    (seed = 0): LoadRevisitPage =>
    (cursor) => {
      const list = ordered(seed);
      const offset = Number(cursor ?? 0);
      const isDone = list.length <= offset + pageSize;
      return Effect.succeed({
        continueCursor: isDone ? null : String(offset + pageSize),
        isDone,
        page: list.slice(offset, offset + pageSize).map(card),
      });
    };
  const query = mock(
    async (
      _operationId: unknown,
      { query: args }: { query: { cursor?: string; shuffleSeed?: number } }
    ) => {
      const { continueCursor, isDone, page } = await Effect.runPromise(
        loadPage(args.shuffleSeed)(args.cursor ?? null)
      );
      return {
        items: page,
        pageInfo: { hasMore: !isDone, nextCursor: continueCursor },
      };
    }
  );
  return { archived, loadPage, query };
}

let view = fakeView([]);
const client = {
  query: (...args: Parameters<typeof view.query>) => view.query(...args),
};
const realAppApi = await import("@/lib/appApi");
mock.module("@/lib/appApi", () => ({
  ...realAppApi,
  appCall: (...args: Parameters<typeof view.query>) =>
    Effect.promise(() => client.query(...args)),
}));
const { configureAnalytics, resetAnalytics } = await import(
  "@teak/shared/analytics"
);
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const {
  REVISIT_MAX_REQUESTS,
  REVISIT_WALK_LIMIT,
  dealRevisitCards,
  useRevisitDeck,
} = await import("../useRevisitDeck");

const dealt = async (
  loadPage: LoadRevisitPage,
  seen: Iterable<string> = []
) => {
  const { cards, exhausted } = await Effect.runPromise(
    dealRevisitCards(loadPage, new Set(seen))
  );
  return { exhausted, ids: cards.map((item) => item.id) };
};

describe("dealRevisitCards", () => {
  test.each([
    [1, [1], [true]],
    [19, [19], [true]],
    [20, [20], [true]],
    [21, [20, 1], [false, true]],
  ])(
    "a view of %d cards deals %j, then is used up",
    async (size, sizes, exhaustedFlags) => {
      view = fakeView(ids("c", size));
      const seen: string[] = [];
      for (const [round, expected] of sizes.entries()) {
        const deal = await dealt(view.loadPage(), seen);
        expect(deal.ids).toHaveLength(expected);
        expect(deal.exhausted).toBe(exhaustedFlags[round] ?? false);
        seen.push(...deal.ids);
      }
      expect(new Set(seen).size).toBe(size);
    }
  );

  test("follows the cursor past an empty Shuffle page", async () => {
    const pages: Record<string, RevisitPage> = {
      start: { continueCursor: "1", isDone: false, page: [] },
      "1": { continueCursor: "2", isDone: false, page: [card("a")] },
      "2": { continueCursor: null, isDone: true, page: [card("b")] },
    };
    const loadPage: LoadRevisitPage = (cursor) =>
      Effect.succeed(pages[cursor ?? "start"] as RevisitPage);
    expect(await dealt(loadPage)).toEqual({
      exhausted: true,
      ids: ["a", "b"],
    });
  });

  test("stops after its request cap when pages stay empty", async () => {
    let requests = 0;
    const empty: LoadRevisitPage = (cursor) => {
      requests += 1;
      return Effect.succeed({
        continueCursor: String(Number(cursor ?? 0) + 1),
        isDone: false,
        page: [],
      });
    };
    expect(await dealt(empty)).toEqual({ exhausted: true, ids: [] });
    expect(requests).toBe(REVISIT_MAX_REQUESTS);
  });

  test("stops at the walk limit when every card there was seen", async () => {
    let requests = 0;
    const endless: LoadRevisitPage = (cursor) => {
      requests += 1;
      const offset = Number(cursor ?? 0);
      return Effect.succeed({
        continueCursor: String(offset + 100),
        isDone: false,
        page: ids(`p${offset}-`, 100).map(card),
      });
    };
    const seenEverything = {
      has: () => true,
    } as unknown as ReadonlySet<string>;
    const deal = await Effect.runPromise(
      dealRevisitCards(endless, seenEverything)
    );
    expect(deal).toEqual({ cards: [], exhausted: true });
    expect(requests).toBe(REVISIT_WALK_LIMIT / 100);
  });
});

let root: Root | undefined;
let deck = {} as ReturnType<typeof useRevisitDeck>;
const events: [string, unknown][] = [];

afterEach(async () => {
  await act(() => root?.unmount());
  root = undefined;
  events.length = 0;
  resetAnalytics();
});

function Harness(props: {
  onArchive: (id: string) => Effect.Effect<boolean>;
  onUnarchive: (id: string) => Effect.Effect<boolean>;
  seed: number;
}) {
  deck = useRevisitDeck({
    onArchive: props.onArchive,
    onUnarchive: props.onUnarchive,
    queryArgs: { shuffleSeed: props.seed, sort: "shuffle", tag: "rv" },
  });
  return null;
}

async function mountDeck(
  cardIds: string[],
  {
    archiveFails = false,
    archiveGate,
  }: { archiveFails?: boolean; archiveGate?: Promise<void> } = {}
) {
  view = fakeView(cardIds);
  configureAnalytics({
    capture: (event, properties) => events.push([event, properties]),
  });
  const onArchive = mock((id: string) =>
    Effect.promise(() => archiveGate ?? Promise.resolve()).pipe(
      Effect.map(() => {
        if (archiveFails) {
          return false;
        }
        view.archived.add(id);
        return true;
      })
    )
  );
  const onUnarchive = mock((id: string) =>
    Effect.sync(() => {
      view.archived.delete(id);
      return true;
    })
  );
  const render = async (seed: number) => {
    await act(() => {
      root?.render(
        <Harness onArchive={onArchive} onUnarchive={onUnarchive} seed={seed} />
      );
    });
    await settle();
  };
  root = createRoot(document.createElement("div"));
  await render(0);
  return { onArchive, onUnarchive, render };
}

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

const step = async (action: () => unknown) => {
  await act(async () => {
    await action();
  });
  await settle();
};

describe("useRevisitDeck", () => {
  test("a failed archive leaves the card on top", async () => {
    await mountDeck(ids("c", 3), { archiveFails: true });
    await step(() => deck.archive());
    expect([deck.position, deck.current?.id, deck.archived]).toEqual([
      1,
      "c0",
      0,
    ]);
    expect(deck.canUndo).toBe(false);
  });

  test("Z pressed while an archive is on its way takes that archive back", async () => {
    let release: () => void = () => undefined;
    const archiveGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { onUnarchive } = await mountDeck(ids("c", 3), { archiveGate });
    let archiving: Promise<void> | undefined;
    let undoing: Promise<void> | undefined;
    await act(() => {
      archiving = deck.archive();
      undoing = deck.undo();
    });
    expect(deck.pending).toBe(true);
    await act(() => deck.keep());
    expect(deck.position).toBe(1);

    release();
    await act(async () => {
      await archiving;
      await undoing;
    });
    await settle();
    expect(onUnarchive).toHaveBeenCalledWith("c0");
    expect([deck.current?.id, deck.archived, deck.canUndo]).toEqual([
      "c0",
      0,
      false,
    ]);
  });

  test("an archive that lands after the view changed leaves the new deal alone", async () => {
    let release: () => void = () => undefined;
    const archiveGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { onUnarchive, render } = await mountDeck(ids("c", 4), {
      archiveGate,
    });
    let archiving: Promise<void> | undefined;
    await act(() => {
      archiving = deck.archive();
    });
    await render(1);
    expect(deck.current?.id).toBe("c3");
    release();
    await act(async () => {
      await archiving;
    });
    await settle();
    expect([deck.position, deck.archived, deck.canUndo]).toEqual([1, 0, false]);
    await step(() => deck.undo());
    expect(onUnarchive).not.toHaveBeenCalled();
  });
});
