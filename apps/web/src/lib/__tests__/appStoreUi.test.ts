import { afterAll, expect } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import * as Atom from "effect/reactivity/Atom";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
const { AppStore, dataOf, skipToken } = await import("../appStore/store");
const { fetchNextPage, pagesAtom, queryAtom, StoreService } = await import(
  "../appStore/ui"
);
afterAll(() => GlobalRegistrator.unregister());

const makeStore = () =>
  AppStore.make({
    gcTimeMs: 1000,
    refetchInterval: () => false,
    retry: () => false,
  });
const settle = () => Effect.sleep(5);

it.live(
  "a shown read runs once, selects, and stops being observed when hidden",
  () =>
    Effect.gen(function* () {
      const store = yield* makeStore();
      let reads = 0;
      const atom = queryAtom({
        queryKey: ["app", "one"],
        queryFn: () =>
          Effect.sync(() => {
            reads += 1;
            return { items: [1, 2] };
          }),
        select: (answer: { items: number[] }) => answer.items,
      });
      const hide = store.registry.mount(atom);
      yield* settle();
      const first = dataOf(store.registry.get(atom));
      expect(first).toEqual([1, 2]);
      // The answer itself doesn't start the read again.
      expect(reads).toBe(1);

      yield* store.invalidateQueries();
      expect(reads).toBe(2);
      // An equal answer keeps its identity, so nothing renders again.
      expect(dataOf(store.registry.get(atom))).toBe(first as number[]);

      hide();
      yield* settle();
      yield* store.invalidateQueries();
      expect(reads).toBe(2);
    })
);

it.live("a skipped read waits", () =>
  Effect.gen(function* () {
    const store = yield* makeStore();
    const atom = queryAtom({ queryKey: ["app", "none"], queryFn: skipToken });
    const hide = store.registry.mount(atom);
    yield* settle();
    expect(store.registry.get(atom)).toMatchObject({
      _tag: "Initial",
      waiting: false,
    });
    hide();
  })
);

it.live("pages read one at a time", () =>
  Effect.gen(function* () {
    const store = yield* makeStore();
    const options = {
      queryKey: ["app", "pages"],
      queryFn: ({ pageParam }: { pageParam: number }) =>
        Effect.succeed([pageParam]),
      initialPageParam: 0,
      getNextPageParam: (_last: number[], pages: number[][]) =>
        pages.length < 2 ? pages.length : undefined,
      select: ({ pages }: { pages: number[][] }) => pages.flat(),
    };
    const atom = pagesAtom<number[], number, number[]>(options);
    const hide = store.registry.mount(atom);
    yield* settle();
    expect(dataOf(store.registry.get(atom).result)).toEqual([0]);
    expect(store.registry.get(atom).hasNextPage).toBe(true);
    yield* fetchNextPage(options).pipe(
      Effect.provideService(StoreService, store)
    );
    expect(dataOf(store.registry.get(atom).result)).toEqual([0, 1]);
    expect(store.registry.get(atom).hasNextPage).toBe(false);
    hide();
  })
);

it.live("a change to a stale list nobody shows doesn't make it fresh", () =>
  Effect.gen(function* () {
    const store = yield* makeStore();
    let answer = ["old"];
    const options = {
      queryKey: ["app", "list"],
      queryFn: () => Effect.sync(() => answer),
      staleTimeMs: 5000,
    };
    yield* store.prefetch(options);
    answer = ["restored", "old"];
    yield* store.invalidateQueries();
    store.setQueryData(options.queryKey, (held: string[] | undefined) => [
      ...(held ?? []),
    ]);

    const atom = queryAtom(options);
    const hide = store.registry.mount(atom);
    yield* settle();
    expect(dataOf(store.registry.get(atom))).toEqual(answer);
    hide();
  })
);

it.live("a read that a change overtook unseen runs again once it shows", () =>
  Effect.gen(function* () {
    const store = yield* makeStore();
    let answer = ["old"];
    const options = {
      queryKey: ["app", "list"],
      queryFn: () =>
        Effect.suspend(() => {
          const now = answer;
          return Effect.as(Effect.sleep(3), now);
        }),
      staleTimeMs: 5000,
    };
    for (const showsWhileReading of [true, false]) {
      answer = ["old"];
      store.clear();
      const early = Effect.runPromise(store.prefetch(options));
      answer = ["restored", "old"];
      yield* store.invalidateQueries();
      if (!showsWhileReading) {
        yield* Effect.promise(() => early);
      }
      const atom = queryAtom(options);
      const hide = store.registry.mount(atom);
      yield* Effect.sleep(20);
      expect(dataOf(store.registry.get(atom))).toEqual(answer);
      hide();
    }
  })
);

// The search box's suggestions read the folders the sidebar already shows.
it.live("a stale read shown again by what redraws with it runs once", () =>
  Effect.gen(function* () {
    const store = yield* makeStore();
    let reads = 0;
    const options = {
      queryKey: ["app", "folders"],
      queryFn: () =>
        Effect.sync(() => {
          reads += 1;
        }).pipe(Effect.andThen(Effect.sleep(3)), Effect.as(["Recipes"])),
      staleTimeMs: 5000,
    };
    const pageAtom = queryAtom(options);
    const againAtom = queryAtom(options);
    const focusedAtom = Atom.make(false).pipe(Atom.keepAlive);
    const sourcesAtom = Atom.make((get) =>
      get(focusedAtom) ? dataOf(get(againAtom)) : undefined
    );
    const suggestionsAtom = Atom.make((get) => {
      get(pageAtom);
      return get(sourcesAtom);
    });
    const headerAtom = Atom.make((get) => {
      get(pageAtom);
      return { folders: get(suggestionsAtom) };
    });
    const hide = store.registry.mount(headerAtom);
    yield* Effect.sleep(20);
    expect(reads).toBe(1);
    for (const entry of store.findAll()) {
      entry.updatedAt = 0;
    }

    store.registry.set(focusedAtom, true);
    yield* Effect.sleep(20);
    expect(reads).toBe(2);
    expect(store.registry.get(headerAtom).folders).toEqual(["Recipes"]);
    hide();
  })
);
