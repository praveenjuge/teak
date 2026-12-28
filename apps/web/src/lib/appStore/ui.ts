import { Context, Effect, Fiber } from "effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as UiAtom from "effect/ui/UiAtom";
import { replaceEqualDeep } from "./replaceEqualDeep";
import {
  type AppStore,
  appStoreAtom,
  dataOf,
  hasPageAfter,
  type InfiniteData,
  type InfiniteQueryOptions,
  type MutationOptions,
  mutation,
  type QueryKey,
  type QueryOptions,
  skipToken,
} from "./store";

/**
 * The app's data store for Effect UI components. A component lists a shared read in `reads` and shows its
 * `AsyncResult`; the store reads it while a component shows it, and polls
 * and refreshes it. Writes are Effects for a Command's
 * body. The page provides the registry and `StoreService` both need.
 */

export class StoreService extends Context.Service<StoreService, AppStore>()(
  "@teak/web/AppStore"
) {}

/** What the app gives an Effect that reads its Atoms or writes to its store. */
export type AppServices = AtomRegistry.AtomRegistry | StoreService;

/** The time by the store's clock; 0 with no store, when nothing has a time. */
export const storeTime = (get: <A>(atom: Atom.Atom<A>) => A): number =>
  get(appStoreAtom)?.now() ?? 0;

interface Selecting<Data, Selected> {
  select?: (data: Data) => Selected;
}

// Its own Atom, so an answer doesn't stop and start the read that brought it.
const observed = (
  options: QueryOptions<never> | InfiniteQueryOptions<never, never>
) =>
  Atom.readable((get) => {
    const store = get(appStoreAtom);
    if (!store) {
      return null;
    }
    const entry = store.entry(options.queryKey, options as never);
    if (options.queryFn !== skipToken && typeof window !== "undefined") {
      get.addFinalizer(store.observe(entry));
    }
    return entry;
  });

const selected = <Data, Selected>(
  result: AsyncResult.AsyncResult<unknown, unknown>,
  select: ((data: Data) => Selected) | undefined,
  previous: AsyncResult.AsyncResult<Selected, unknown> | undefined
) => {
  const held = previous && dataOf(previous);
  return AsyncResult.map(result, (data) =>
    replaceEqualDeep(
      held,
      select ? select(data as Data) : (data as unknown as Selected)
    )
  );
};

/** One read's answer, from the options a factory in `lib/queries/` makes. */
export const queryAtom = <Data, Selected = Data>(
  options: QueryOptions<Data> & Selecting<Data, Selected>
): Atom.Atom<AsyncResult.AsyncResult<Selected, unknown>> => {
  const entryAtom = observed(options as never);
  return Atom.readable((get) => {
    const entry = get(entryAtom);
    if (!entry) {
      return AsyncResult.initial();
    }
    const self = get.self<AsyncResult.AsyncResult<Selected, unknown>>();
    return selected(
      get(entry.atom).result,
      options.select,
      self._tag === "Some" ? self.value : undefined
    );
  });
};

export interface Pages<Selected> {
  readonly fetchingNextPage: boolean;
  readonly hasNextPage: boolean;
  readonly result: AsyncResult.AsyncResult<Selected, unknown>;
}

/** A list read a page at a time; `fetchNextPage` reads the next one. */
export const pagesAtom = <Page, Param, Selected = InfiniteData<Page, Param>>(
  options: InfiniteQueryOptions<Page, Param> &
    Selecting<InfiniteData<Page, Param>, Selected>
): Atom.Atom<Pages<Selected>> => {
  const entryAtom = observed(options as never);
  return Atom.readable((get) => {
    const entry = get(entryAtom);
    if (!entry) {
      return {
        fetchingNextPage: false,
        hasNextPage: false,
        result: AsyncResult.initial(),
      };
    }
    const state = get(entry.atom);
    const self = get.self<Pages<Selected>>();
    return {
      fetchingNextPage: state.fetchingNextPage,
      hasNextPage: hasPageAfter(options as never, dataOf(state.result)),
      result: selected(
        state.result,
        options.select,
        self._tag === "Some" ? self.value.result : undefined
      ),
    };
  });
};

/** A read a component lists in `reads`. */
export const shareQuery = <const Name extends string, Data, Selected = Data>(
  name: Name,
  options: QueryOptions<Data> & Selecting<Data, Selected>
) => UiAtom.share(queryAtom(options), { name });

/**
 * A read per input, which the reader picks with `select`:
 * `reads: { card: { provider: Card, select: (_model, { id }) => id } }`.
 * Keep the input a string, or another value equal by value.
 */
export const shareQueries = <
  const Name extends string,
  Input,
  Data,
  Selected = Data,
>(
  name: Name,
  options: (input: Input) => QueryOptions<Data> & Selecting<Data, Selected>
) =>
  UiAtom.family(
    Atom.family((input: Input) => queryAtom(options(input))),
    { name }
  );

export const sharePages = <
  const Name extends string,
  Page,
  Param,
  Selected = InfiniteData<Page, Param>,
>(
  name: Name,
  options: InfiniteQueryOptions<Page, Param> &
    Selecting<InfiniteData<Page, Param>, Selected>
) => UiAtom.share(pagesAtom(options), { name });

/** A list per input, as `shareQueries` is a read per input. */
export const sharePagesBy = <
  const Name extends string,
  Input,
  Page,
  Param,
  Selected = InfiniteData<Page, Param>,
>(
  name: Name,
  options: (
    input: Input
  ) => InfiniteQueryOptions<Page, Param> &
    Selecting<InfiniteData<Page, Param>, Selected>
) =>
  UiAtom.family(
    Atom.family((input: Input) => pagesAtom(options(input))),
    { name }
  );

export const fetchNextPage = (options: {
  readonly queryKey: QueryKey;
}): Effect.Effect<void, unknown, StoreService> =>
  StoreService.use((store) =>
    store.fetchNextPage(store.entry(options.queryKey))
  );

/** Reads a query again now, every loaded page of a list included. */
export const readAgain = (options: {
  readonly queryKey: QueryKey;
}): Effect.Effect<void, never, StoreService> =>
  StoreService.use((store) =>
    store.invalidateQueries({ queryKey: options.queryKey })
  );

/**
 * Finishes `effect` even if the Command that runs it stops first. It starts at
 * once, so a write shows before the next one works out what to change.
 */
export const detached = <A, E, R>(
  effect: Effect.Effect<A, E, R>
): Effect.Effect<A, E, R> =>
  effect.pipe(
    Effect.forkDetach({ startImmediately: true }),
    Effect.flatMap(Fiber.join)
  );

/** As `writer`, for code that already has the store. */
export const writeTo =
  <Result, Variables>(
    store: AppStore,
    options: MutationOptions<Result, Variables>
  ) =>
  (variables: Variables): Effect.Effect<Result, unknown> =>
    detached(mutation(store, options, variables));

/**
 * Sends a write made by `v1Mutation`, for a Command's layer:
 * `toLayer(Effect.map(writer(v1Mutation("updateMe")), (send) => ...))`.
 * A Command stops when its component unmounts; the write carries on, so
 * leaving a page never leaves an optimistic update half done.
 */
export const writer = <Result, Variables>(
  options: MutationOptions<Result, Variables>
) => Effect.map(StoreService, (store) => writeTo(store, options));

/** Runs with the app's Atoms and store, for a Command's layer. */
export const withApp = <A, B>(
  run: (args: A) => Effect.Effect<B, never, AppServices>
) =>
  Effect.map(
    Effect.context<AppServices>(),
    (services) => (args: A) =>
      Effect.provideContext(run(args), services).pipe(Effect.asVoid)
  );
