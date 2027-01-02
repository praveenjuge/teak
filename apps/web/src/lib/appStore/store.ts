import {
  Cause,
  Clock,
  Effect,
  Exit,
  Fiber,
  FiberMap,
  FiberSet,
  Latch,
  Option,
  PubSub,
  Schedule,
  type Scope,
  Semaphore,
  Stream,
} from "effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Reactivity from "effect/reactivity/Reactivity";
import { listen } from "../scoped";
import { replaceEqualDeep } from "./replaceEqualDeep";

/**
 * The app's data store, on Effect Atoms. Every read the screens make is an
 * entry keyed by its operation and input, whose state is an `AsyncResult` in a
 * writable Atom, so a change redraws exactly the screens that show it.
 *
 * An entry reads again when a screen starts showing it, when the window regains
 * focus, while its answer shows work in progress (`refetchInterval`) and when a
 * write it depends on settles. Writes run in call order per scope. A read
 * retries unless the API refused it, and one that a newer read overtook is
 * dropped.
 *
 * `AppStore.make` opens a store in a Scope, which holds every fiber it starts.
 * Changing what it holds is immediate, so an optimistic update is one step.
 */

export type QueryKey = readonly unknown[];

/** Marks a read that doesn't run, such as one waiting for its input. */
export const skipToken: unique symbol = Symbol.for("@teak/web/skipToken");
export type SkipToken = typeof skipToken;

export interface InfiniteData<Page, Param = unknown> {
  pageParams: Param[];
  pages: Page[];
}

export interface QueryFunctionContext<Param = unknown> {
  client: AppStore;
  pageParam: Param;
  queryKey: QueryKey;
}

export type QueryFunction<Data, Param = unknown> = (
  context: QueryFunctionContext<Param>
) => Effect.Effect<Data, unknown>;

export interface QueryOptions<Data> {
  queryFn: QueryFunction<Data, undefined> | SkipToken;
  queryKey: QueryKey;
  staleTimeMs?: number;
}

export interface InfiniteQueryOptions<Page, Param> {
  getNextPageParam: (
    lastPage: Page,
    pages: Page[],
    lastParam: Param,
    params: Param[]
  ) => Param | undefined;
  initialPageParam: Param;
  queryFn: QueryFunction<Page, Param> | SkipToken;
  queryKey: QueryKey;
  staleTimeMs?: number;
}

type AnyQueryOptions =
  QueryOptions<unknown> | InfiniteQueryOptions<unknown, unknown>;

const isInfinite = (
  options: AnyQueryOptions
): options is InfiniteQueryOptions<unknown, unknown> =>
  "getNextPageParam" in options;

export interface MutationOptions<Result, Variables> {
  /** What the write changes on screen, for `StorePolicies.writes`. */
  readonly meta?: unknown;
  readonly mutationFn: (variables: Variables) => Effect.Effect<Result, unknown>;
  readonly mutationKey?: QueryKey;
  /** Changes the store at once, and answers what puts it back on failure. */
  readonly optimistic?: (store: AppStore, variables: Variables) => () => void;
  readonly scope?: { readonly id: string };
}

declare const dataTag: unique symbol;

export type DataTag<Key, Data> = Key & { readonly [dataTag]?: Data };

export type DataOf<Key> = Key extends { readonly [dataTag]?: infer Data }
  ? Data
  : unknown;

export const queryOptions = <Data, const Key extends QueryKey>(options: {
  queryFn: QueryFunction<Data, undefined> | SkipToken;
  queryKey: Key;
}) =>
  options as {
    queryFn: QueryFunction<Data, undefined> | SkipToken;
    queryKey: DataTag<Key, Data>;
  };

export const infiniteQueryOptions = <Page, Param, const Key extends QueryKey>(
  options: Omit<InfiniteQueryOptions<Page, Param>, "queryKey"> & {
    queryKey: Key;
  }
) =>
  options as Omit<InfiniteQueryOptions<Page, Param>, "queryKey"> & {
    queryKey: DataTag<Key, InfiniteData<Page, Param>>;
  };

export interface QueryState<Data = unknown> {
  readonly fetchingNextPage: boolean;
  readonly result: AsyncResult.AsyncResult<Data, unknown>;
}

export interface QueryFilter {
  predicate?: (query: Query) => boolean;
  queryKey?: QueryKey;
}

export interface Query {
  readonly queryKey: QueryKey;
  readonly state: {
    readonly data: unknown;
    readonly error: unknown;
    readonly status: "error" | "pending" | "success";
  };
}

/** How a write ended: with its answer, or `failed` when it didn't land. */
export interface WriteOutcome {
  readonly failed?: boolean;
  readonly result?: unknown;
  readonly variables?: unknown;
}

export interface StorePolicies {
  readonly gcTimeMs: number;
  /**
   * The `Reactivity` keys a read shows, such as `"tags"` for the tag list:
   * `invalidateKeys` with one of them reads it again.
   */
  readonly keysOf?: (queryKey: QueryKey) => readonly string[] | undefined;
  readonly refetchInterval: (query: Query, store: AppStore) => number | false;
  readonly retry: (failures: number, error: unknown) => boolean;
  /** What follows from a write, by its `meta`. */
  readonly writes?: {
    /**
     * Moves on with each write that changes what a read shows: an answer
     * asked for before one is dropped, and asked for again.
     */
    readonly epoch?: (store: AppStore, queryKey: QueryKey) => number;
    readonly settled: (
      store: AppStore,
      meta: unknown,
      outcome: WriteOutcome
    ) => Effect.Effect<void>;
    /** Before the write's optimistic update. */
    readonly started: (
      store: AppStore,
      meta: unknown,
      variables: unknown
    ) => void;
  };
}

const byKey = (a: string, b: string) => {
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
};

export const hashKey = (queryKey: QueryKey): string =>
  JSON.stringify(queryKey, (_, value: unknown) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(
          Object.entries(value as Record<string, unknown>)
            .filter(([, field]) => field !== undefined)
            .sort(([a], [b]) => byKey(a, b))
        )
      : value
  );

const startsWith = (queryKey: QueryKey, prefix: QueryKey) =>
  prefix.length <= queryKey.length &&
  prefix.every((part, index) => hashKey([part]) === hashKey([queryKey[index]]));

export const dataOf = <Data>(
  result: AsyncResult.AsyncResult<Data, unknown>
): Data | undefined => {
  if (AsyncResult.isSuccess(result)) {
    return result.value;
  }
  if (AsyncResult.isFailure(result)) {
    return Option.getOrUndefined(result.previousSuccess)?.value;
  }
  return undefined;
};

export const errorOf = (result: AsyncResult.AsyncResult<unknown, unknown>) =>
  AsyncResult.isFailure(result) ? Cause.squash(result.cause) : null;

const statusOf = (result: AsyncResult.AsyncResult<unknown, unknown>) => {
  if (AsyncResult.isFailure(result)) {
    return "error" as const;
  }
  return AsyncResult.isSuccess(result)
    ? ("success" as const)
    : ("pending" as const);
};

const INITIAL: QueryState = {
  fetchingNextPage: false,
  result: AsyncResult.initial(),
};

class Entry {
  readonly atom: Atom.Writable<QueryState>;
  readonly hash: string;
  options: AnyQueryOptions | undefined;
  observers = 0;
  generation = 0;
  /** The read a change overtook while nothing on screen waited for it. */
  overtaken = -1;
  reading: Fiber.Fiber<void, unknown> | undefined;
  updatedAt = 0;
  unregister: (() => void) | undefined;

  readonly store: AppStore;
  readonly queryKey: QueryKey;

  constructor(store: AppStore, queryKey: QueryKey) {
    this.store = store;
    this.queryKey = queryKey;
    this.hash = hashKey(queryKey);
    this.atom = Atom.make(INITIAL).pipe(
      Atom.keepAlive,
      Atom.withLabel(`app:${this.hash}`)
    );
  }

  get state(): QueryState {
    return this.store.registry.get(this.atom);
  }

  set state(next: QueryState) {
    this.store.registry.set(this.atom, next);
  }

  get query(): Query {
    const { result } = this.state;
    return {
      queryKey: this.queryKey,
      state: {
        data: dataOf(result),
        error: errorOf(result),
        status: statusOf(result),
      },
    };
  }
}

export interface DehydratedEntry {
  readonly data: unknown;
  readonly queryKey: QueryKey;
  readonly updatedAt: number;
}

/** The store a registry belongs to, for Atoms derived from its reads. */
export const appStoreAtom: Atom.Writable<AppStore | null> =
  Atom.make<AppStore | null>(null).pipe(Atom.keepAlive);

/** How long reads that `refreshSoon` asks for wait for one another. */
const REFRESH_TOGETHER_MS = 100;

const inBrowser = () => typeof window !== "undefined";

/** Runs an Effect now, in a fiber the store's Scope holds. */
type Run = (effect: Effect.Effect<void, unknown>) => Fiber.Fiber<void, unknown>;

interface Parts {
  readonly answers: PubSub.PubSub<Query>;
  readonly clock: Clock.Clock;
  /** Waits by name: starting one again replaces the one before. */
  readonly later: {
    readonly cancel: (name: string) => void;
    readonly start: (
      name: string,
      millis: number,
      then: Effect.Effect<void>
    ) => void;
    readonly waits: (name: string) => boolean;
  };
  readonly policies: StorePolicies;
  readonly reactivity: Reactivity.Reactivity;
  readonly registry: AtomRegistry.AtomRegistry;
  readonly run: Run;
}

export class AppStore {
  /** Opens a store that stops everything it started with the Scope. */
  static readonly make = Effect.fnUntraced(function* (
    policies: StorePolicies,
    options: { readonly registry?: AtomRegistry.AtomRegistry } = {}
  ) {
    const waits = yield* FiberMap.make<string>();
    const startWait = yield* FiberMap.runtime(waits)<never>();
    const run = yield* FiberSet.makeRuntime<never, void, unknown>();
    const store = new AppStore({
      answers: yield* PubSub.unbounded<Query>(),
      clock: yield* Clock.Clock,
      later: {
        cancel: (name) =>
          Option.map(FiberMap.getUnsafe(waits, name), (fiber) =>
            fiber.interruptUnsafe()
          ),
        start: (name, millis, then) => {
          startWait(name, Effect.andThen(Effect.sleep(millis), then));
        },
        waits: (name) => FiberMap.hasUnsafe(waits, name),
      },
      policies,
      reactivity: yield* Reactivity.make,
      registry: options.registry ?? AtomRegistry.make(),
      run,
    });
    yield* Effect.addFinalizer(() => Effect.sync(() => store.clear()));
    return store;
  });

  readonly registry: AtomRegistry.AtomRegistry;
  /** Key-based invalidation: see `StorePolicies.keysOf`. */
  readonly reactivity: Reactivity.Reactivity;
  /** Each read as it answers, for a subscription opened with `subscribe`. */
  readonly answers: PubSub.PubSub<Query>;
  private readonly entries = new Map<string, Entry>();
  private readonly scopes = new Map<string, Semaphore.Semaphore>();
  private readonly refreshes: ((query: Query) => boolean)[] = [];
  private readonly parts: Parts;

  private constructor(parts: Parts) {
    this.parts = parts;
    this.answers = parts.answers;
    this.reactivity = parts.reactivity;
    this.registry = parts.registry;
    this.registry.set(appStoreAtom, this);
  }

  /**
   * Reads every entry on screen again whenever the window regains focus
   * (`Atom.windowFocusSignal`), so a card saved elsewhere (the extension,
   * the API) shows on the way back, and again when the browser is back
   * online. Browser only.
   */
  get followWindow(): Effect.Effect<void, never, Scope.Scope> {
    const again = () => this.refetchObserved();
    return Effect.andThen(
      AtomRegistry.toStream(this.registry, Atom.windowFocusSignal).pipe(
        Stream.drop(1),
        Stream.runForEach(() => Effect.sync(again)),
        Effect.forkScoped({ startImmediately: true })
      ),
      listen(window, "online", again)
    );
  }

  /** The time, by the clock the store was opened with. */
  now() {
    return this.parts.clock.currentTimeMillisUnsafe();
  }

  entry(queryKey: QueryKey, options?: AnyQueryOptions): Entry {
    const hash = hashKey(queryKey);
    let entry = this.entries.get(hash);
    if (!entry) {
      entry = new Entry(this, queryKey);
      this.entries.set(hash, entry);
      const keys = this.parts.policies.keysOf?.(queryKey);
      if (keys?.length) {
        const shown = entry;
        entry.unregister = this.reactivity.registerUnsafe(keys, () =>
          this.readAgain(shown)
        );
      }
      this.scheduleGc(entry);
    }
    if (options && options.queryFn !== skipToken) {
      entry.options = options;
    }
    return entry;
  }

  findAll(filter: QueryFilter = {}): Entry[] {
    return [...this.entries.values()].filter(
      (entry) =>
        (!filter.queryKey || startsWith(entry.queryKey, filter.queryKey)) &&
        (!filter.predicate || filter.predicate(entry.query))
    );
  }

  getQueryData<Data = never, Key extends QueryKey = QueryKey>(
    queryKey: Key
  ): ([Data] extends [never] ? DataOf<Key> : Data) | undefined {
    const entry = this.entries.get(hashKey(queryKey));
    return entry ? (dataOf(entry.state.result) as never) : undefined;
  }

  getQueryState(queryKey: QueryKey): Query["state"] | undefined {
    return this.entries.get(hashKey(queryKey))?.query.state;
  }

  getQueriesData<Data>(filter: QueryFilter): [QueryKey, Data | undefined][] {
    return this.findAll(filter).map((entry) => [
      entry.queryKey,
      dataOf(entry.state.result) as Data | undefined,
    ]);
  }

  setQueryData<
    Data = never,
    Key extends QueryKey = QueryKey,
    Held = [Data] extends [never] ? DataOf<Key> : Data,
  >(
    queryKey: Key,
    update: Held | ((current: Held | undefined) => Held | undefined)
  ): Held | undefined {
    const entry = this.entry(queryKey);
    const current = dataOf(entry.state.result) as Held | undefined;
    const next =
      typeof update === "function"
        ? (update as (current: Held | undefined) => Held | undefined)(current)
        : update;
    if (next === undefined) {
      return current;
    }
    // A change to what is held doesn't make it newer: a list marked stale
    // still reads again when a screen shows it.
    if (current === undefined) {
      entry.updatedAt = this.now();
    }
    entry.state = {
      ...entry.state,
      result: AsyncResult.success(next, {
        waiting: AsyncResult.isWaiting(entry.state.result),
      }),
    };
    return next;
  }

  /** Puts back what a key held before a change, which may be nothing. */
  restoreQueryData(queryKey: QueryKey, held: unknown) {
    if (held !== undefined) {
      this.setQueryData(queryKey, held);
      return;
    }
    const entry = this.entry(queryKey);
    entry.updatedAt = 0;
    entry.state = {
      ...entry.state,
      result: AsyncResult.initial(AsyncResult.isWaiting(entry.state.result)),
    };
  }

  observe(entry: Entry): () => void {
    entry.observers += 1;
    this.parts.later.cancel(`drop ${entry.hash}`);
    if (entry.overtaken === entry.generation) {
      entry.reading = undefined;
    }
    if (
      entry.options &&
      entry.options.queryFn !== skipToken &&
      !this.isFresh(entry, entry.options.staleTimeMs)
    ) {
      this.start(entry);
    }
    this.schedulePoll(entry);
    return () => {
      entry.observers -= 1;
      if (entry.observers === 0) {
        this.parts.later.cancel(`poll ${entry.hash}`);
        this.scheduleGc(entry);
      }
    };
  }

  /** Drops an entry nobody shows, in a while. */
  private scheduleGc(entry: Entry) {
    if (!inBrowser()) {
      return;
    }
    this.parts.later.start(
      `drop ${entry.hash}`,
      this.parts.policies.gcTimeMs,
      Effect.sync(() => {
        if (entry.observers === 0 && !entry.reading) {
          this.entries.delete(entry.hash);
          entry.unregister?.();
        }
      })
    );
  }

  private schedulePoll(entry: Entry) {
    const name = `poll ${entry.hash}`;
    const interval =
      entry.observers > 0 &&
      inBrowser() &&
      this.parts.policies.refetchInterval(entry.query, this);
    if (interval === false) {
      this.parts.later.cancel(name);
      return;
    }
    this.parts.later.start(
      name,
      interval,
      Effect.sync(() => {
        this.start(entry);
      })
    );
  }

  private start(entry: Entry): Fiber.Fiber<void, unknown> | undefined {
    if (entry.reading) {
      return entry.reading;
    }
    const options = entry.options;
    if (!options || options.queryFn === skipToken) {
      return;
    }
    const read = isInfinite(options)
      ? this.readPages(entry, options)
      : this.readPastWrites(entry, options.queryFn);
    return this.run(entry, read);
  }

  fetch(entry: Entry): Effect.Effect<void, unknown> {
    return Effect.suspend(() => joined(this.start(entry)));
  }

  fetchNextPage(entry: Entry): Effect.Effect<void, unknown> {
    return Effect.suspend(() => {
      const options = entry.options;
      const data = dataOf(entry.state.result) as
        InfiniteData<unknown> | undefined;
      if (
        !(options && isInfinite(options) && data) ||
        options.queryFn === skipToken
      ) {
        return Effect.void;
      }
      if (entry.reading) {
        const pending = joined(entry.reading);
        return entry.state.fetchingNextPage
          ? pending
          : Effect.andThen(pending, () => {
              const refreshed = dataOf(entry.state.result) as
                InfiniteData<unknown> | undefined;
              return refreshed && refreshed.pages.length === data.pages.length
                ? this.fetchNextPage(entry)
                : Effect.void;
            });
      }
      const next = nextParamOf(options, data);
      if (next === undefined) {
        return Effect.void;
      }
      const queryFn = options.queryFn;
      const read = this.readOnce(entry, queryFn, next).pipe(
        Effect.map((page): InfiniteData<unknown> => ({
          pageParams: [...data.pageParams, next],
          pages: [...data.pages, page],
        }))
      );
      return joined(this.run(entry, read, { fetchingNextPage: true }));
    });
  }

  hasNextPage(entry: Entry): boolean {
    return hasPageAfter(entry.options, dataOf(entry.state.result));
  }

  private isFresh(entry: Entry, staleTimeMs = 0) {
    return (
      AsyncResult.isSuccess(entry.state.result) &&
      this.now() - entry.updatedAt < staleTimeMs
    );
  }

  private readOnce<Param>(
    entry: Entry,
    queryFn: QueryFunction<unknown, Param>,
    pageParam: Param
  ): Effect.Effect<unknown, unknown> {
    let failures = 0;
    return Effect.suspend(() =>
      queryFn({ client: this, pageParam, queryKey: entry.queryKey })
    ).pipe(
      Effect.retry({
        schedule: Schedule.exponential("1 second"),
        while: (error) => {
          failures += 1;
          return this.parts.policies.retry(failures, error);
        },
      })
    );
  }

  /**
   * One read, asked again when a write overtook it: its answer may be from
   * before the write, and would put the old data back on screen.
   */
  private readPastWrites(
    entry: Entry,
    queryFn: QueryFunction<unknown, undefined>
  ): Effect.Effect<unknown, unknown> {
    const epochNow = () =>
      this.parts.policies.writes?.epoch?.(this, entry.queryKey) ?? 0;
    return Effect.suspend(() => {
      const { generation } = entry;
      const epoch = epochNow();
      return Effect.flatMap(
        this.readOnce(entry, queryFn, undefined),
        (value) => {
          const current = epochNow() === epoch;
          // Once a newer read has taken its place, nobody waits for this one.
          return current || generation !== entry.generation
            ? Effect.succeed(value)
            : this.readPastWrites(entry, queryFn);
        }
      );
    });
  }

  private readPages(
    entry: Entry,
    options: InfiniteQueryOptions<unknown, unknown>
  ): Effect.Effect<InfiniteData<unknown>, unknown> {
    const queryFn = options.queryFn as QueryFunction<unknown, unknown>;
    const held = dataOf(entry.state.result) as
      InfiniteData<unknown> | undefined;
    const count = Math.max(1, held?.pages.length ?? 0);
    const self = this;
    return Effect.gen(function* () {
      const data: InfiniteData<unknown> = { pageParams: [], pages: [] };
      let param: unknown = held?.pageParams[0] ?? options.initialPageParam;
      while (data.pages.length < count) {
        const page = yield* self.readOnce(entry, queryFn, param);
        data.pages.push(page);
        data.pageParams.push(param);
        const next = nextParamOf(options, data);
        if (next === undefined) {
          break;
        }
        param = next;
      }
      return data;
    });
  }

  private run(
    entry: Entry,
    read: Effect.Effect<unknown, unknown>,
    showing: Partial<QueryState> = {}
  ) {
    const generation = ++entry.generation;
    const begun = Latch.makeUnsafe();
    const settle = (next: QueryState) => {
      if (generation !== entry.generation) {
        return;
      }
      entry.state = next;
      entry.reading = undefined;
      this.schedulePoll(entry);
    };
    const reading = this.parts.run(
      Latch.await(begun).pipe(
        Effect.andThen(read),
        Effect.tapError((error) =>
          Effect.sync(() =>
            settle({
              fetchingNextPage: false,
              result: AsyncResult.failWithPrevious(error, {
                previous: Option.some(entry.state.result),
              }),
            })
          )
        ),
        Effect.flatMap((value) => {
          if (generation !== entry.generation) {
            return Effect.void;
          }
          entry.updatedAt = entry.overtaken === generation ? 0 : this.now();
          settle({
            fetchingNextPage: false,
            result: AsyncResult.success(
              replaceEqualDeep(dataOf(entry.state.result), value)
            ),
          });
          return Effect.asVoid(PubSub.publish(this.answers, entry.query));
        })
      )
    );
    entry.reading = reading;
    reading.addObserver(() => {
      if (entry.reading === reading) {
        entry.reading = undefined;
      }
    });
    // Only now that the read is known: this redraws what shows the entry at
    // once, and an Atom rebuilt by that observes it again. Finding no read
    // under way it would start one, which redraws it, without end.
    entry.state = {
      ...entry.state,
      ...showing,
      result: AsyncResult.waiting(entry.state.result),
    };
    begun.openUnsafe();
    return reading;
  }

  prefetch(
    options: AnyQueryOptions,
    staleTimeMs = options.staleTimeMs
  ): Effect.Effect<void> {
    return Effect.suspend(() => {
      const entry = this.entry(options.queryKey, options);
      if (this.isFresh(entry, staleTimeMs)) {
        return Effect.void;
      }
      return Effect.ignore(this.fetch(entry));
    });
  }

  ensureQueryData<Data>(
    options: QueryOptions<Data>
  ): Effect.Effect<Data, unknown> {
    return Effect.suspend(() => {
      const entry = this.entry(options.queryKey, options as AnyQueryOptions);
      if (AsyncResult.isSuccess(entry.state.result)) {
        return Effect.succeed(entry.state.result.value as Data);
      }
      return this.fetch(entry).pipe(
        Effect.map(() => dataOf(entry.state.result) as Data)
      );
    });
  }

  /** Marks reads stale, and starts those on screen again. */
  private readAll(filter: QueryFilter): Fiber.Fiber<void, unknown>[] {
    return this.findAll(filter)
      .filter((entry) => {
        markStale(entry);
        return entry.observers > 0;
      })
      .flatMap((entry) => {
        entry.reading = undefined;
        const read = this.start(entry);
        return read ? [read] : [];
      });
  }

  /** As `refresh`, and waits for the new answers. */
  invalidateQueries(filter: QueryFilter = {}): Effect.Effect<void> {
    return Effect.suspend(() =>
      Effect.forEach(
        this.readAll(filter),
        (read) => Effect.ignore(Fiber.join(read)),
        { concurrency: "unbounded", discard: true }
      )
    );
  }

  /** Marks reads stale and reads again those on screen, on their own. */
  refresh(filter: QueryFilter = {}): Effect.Effect<void> {
    return Effect.sync(() => {
      this.readAll(filter);
    });
  }

  /** As `refresh`, a moment later, once for all that ask meanwhile. */
  refreshSoon(predicate: (query: Query) => boolean): Effect.Effect<void> {
    return Effect.sync(() => {
      this.refreshes.push(predicate);
      if (this.parts.later.waits("refresh")) {
        return;
      }
      this.parts.later.start(
        "refresh",
        REFRESH_TOGETHER_MS,
        Effect.suspend(() => {
          const asked = this.refreshes.splice(0);
          return this.refresh({
            predicate: (query) => asked.some((matches) => matches(query)),
          });
        })
      );
    });
  }

  /** Marks a read stale, and reads it again now when a screen shows it. */
  private readAgain(entry: Entry) {
    markStale(entry);
    if (entry.observers > 0) {
      entry.reading = undefined;
      this.start(entry);
    }
  }

  /** Reads again every read that shows one of `keys` (`keysOf`). */
  invalidateKeys(keys: readonly string[]): Effect.Effect<void> {
    return this.reactivity.invalidate(keys);
  }

  private refetchObserved() {
    for (const entry of this.entries.values()) {
      if (entry.observers > 0) {
        this.start(entry);
      }
    }
  }

  cancelQueries(filter: QueryFilter = {}): Effect.Effect<void> {
    return Effect.sync(() => {
      for (const entry of this.findAll(filter)) {
        if (!entry.reading) {
          continue;
        }
        entry.generation += 1;
        entry.reading = undefined;
        entry.state = {
          fetchingNextPage: false,
          result: stopWaiting(entry.state.result),
        };
      }
    });
  }

  clear() {
    for (const entry of this.entries.values()) {
      entry.unregister?.();
      this.parts.later.cancel(`poll ${entry.hash}`);
      this.parts.later.cancel(`drop ${entry.hash}`);
      entry.generation += 1;
      entry.state = INITIAL;
    }
    this.entries.clear();
    this.refreshes.length = 0;
    this.parts.later.cancel("refresh");
  }

  /** A write begins; its optimistic update comes next. */
  writeStarted(meta: unknown, variables?: unknown) {
    this.parts.policies.writes?.started(this, meta, variables);
  }

  writeSettled(meta: unknown, outcome: WriteOutcome = {}): Effect.Effect<void> {
    return Effect.suspend(
      () =>
        this.parts.policies.writes?.settled(this, meta, outcome) ?? Effect.void
    );
  }

  inScope<A, E>(
    scope: string | undefined,
    write: Effect.Effect<A, E>
  ): Effect.Effect<A, E> {
    if (!scope) {
      return write;
    }
    return Effect.suspend(() => {
      let semaphore = this.scopes.get(scope);
      if (!semaphore) {
        semaphore = Semaphore.makeUnsafe(1);
        this.scopes.set(scope, semaphore);
      }
      return Semaphore.withPermit(semaphore)(write);
    });
  }

  dehydrate(): DehydratedEntry[] {
    return [...this.entries.values()]
      .filter((entry) => AsyncResult.isSuccess(entry.state.result))
      .map((entry) => ({
        data: dataOf(entry.state.result),
        queryKey: entry.queryKey,
        updatedAt: entry.updatedAt,
      }));
  }

  hydrate(entries: readonly DehydratedEntry[]) {
    for (const { data, queryKey, updatedAt } of entries) {
      const entry = this.entry(queryKey);
      if (entry.updatedAt >= updatedAt) {
        continue;
      }
      entry.updatedAt = updatedAt;
      entry.state = hydrated(data);
    }
  }

  /**
   * As `hydrate`, for a page this browser kept: nothing reads its answers again
   * until the server's page is here. That page's answers then take their place,
   * and what a person changed meanwhile, or the page lacks, is read again. No
   * page (`null`) reads all of them again.
   */
  hydrateKept(
    entries: readonly DehydratedEntry[]
  ): (fresh: readonly DehydratedEntry[] | null) => void {
    const kept = new Map(
      entries.map(({ data, queryKey }) => {
        const entry = this.entry(queryKey);
        entry.updatedAt = this.now();
        entry.state = hydrated(data);
        return [entry, entry.state] as const;
      })
    );
    return (fresh) => {
      for (const { data, queryKey } of fresh ?? []) {
        const entry = this.entry(queryKey);
        if (entry.state !== (kept.get(entry) ?? INITIAL)) {
          continue;
        }
        kept.delete(entry);
        entry.updatedAt = this.now();
        entry.state = hydrated(
          replaceEqualDeep(dataOf(entry.state.result), data)
        );
      }
      for (const entry of kept.keys()) {
        this.readAgain(entry);
      }
    };
  }
}

const hydrated = (data: unknown): QueryState => ({
  fetchingNextPage: false,
  result: AsyncResult.success(data),
});

const markStale = (entry: Entry) => {
  entry.updatedAt = 0;
  if (entry.observers === 0 && entry.reading) {
    entry.overtaken = entry.generation;
  }
};

export const hasPageAfter = (
  options: AnyQueryOptions | undefined,
  data: unknown
): boolean =>
  Boolean(
    options &&
    isInfinite(options) &&
    data &&
    nextParamOf(options, data as InfiniteData<unknown>) !== undefined
  );

const nextParamOf = (
  options: InfiniteQueryOptions<unknown, unknown>,
  data: InfiniteData<unknown>
) => {
  const last = data.pages.length - 1;
  return last < 0
    ? undefined
    : options.getNextPageParam(
        data.pages[last],
        data.pages,
        data.pageParams[last],
        data.pageParams
      );
};

const stopWaiting = (result: AsyncResult.AsyncResult<unknown, unknown>) => {
  if (AsyncResult.isSuccess(result)) {
    return AsyncResult.success(result.value, { timestamp: result.timestamp });
  }
  if (AsyncResult.isFailure(result)) {
    return AsyncResult.failure(result.cause, {
      previousSuccess: result.previousSuccess,
    });
  }
  return AsyncResult.initial();
};

const joined = (read: Fiber.Fiber<void, unknown> | undefined) =>
  read ? Fiber.join(read) : Effect.void;

/** One write, with its optimistic update, scope and refresh. */
export const mutation = <Result, Variables>(
  store: AppStore,
  { meta, mutationFn, optimistic, scope }: MutationOptions<Result, Variables>,
  variables: Variables
): Effect.Effect<Result, unknown> =>
  Effect.suspend(() => {
    store.writeStarted(meta, variables);
    const undo = optimistic?.(store, variables);
    return store
      .inScope(
        scope?.id,
        Effect.suspend(() => mutationFn(variables))
      )
      .pipe(
        Effect.onExit((exit) => {
          if (Exit.isSuccess(exit)) {
            return store.writeSettled(meta, { result: exit.value, variables });
          }
          undo?.();
          return store.writeSettled(meta, { failed: true, variables });
        })
      );
  });
