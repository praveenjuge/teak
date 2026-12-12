import { Cause, Effect, Fiber, Option, Schedule, Semaphore } from "effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { replaceEqualDeep } from "./replaceEqualDeep";

/**
 * The app's data store, on Effect Atoms. Every read the screens make (a
 * `/v1` operation and its input, `lib/appQueries.ts`) is an entry keyed by
 * its key, `["app", <operation ID>, <input>, ...]`, whose state is an
 * `AsyncResult` in a writable Atom of the store's `AtomRegistry`: screens
 * read it with `@effect/atom-react` (`lib/appStore/react.tsx`), so a change
 * re-renders exactly the screens that show it.
 *
 * The store decides when an entry reads again: when a screen starts
 * showing it, when the window regains focus, while its answer shows work
 * in progress (`refetchInterval`) and when a write it depends on settles
 * (`invalidate`). Writes run in call order per scope (`runMutation`).
 * A read is an Effect: it retries on a `Schedule` unless the API refused
 * it, and one that a newer read or a cancel overtook is dropped.
 */

/** A read's key: `["app", <operation ID>, <input>, ...]`. */
export type QueryKey = readonly unknown[];

/** Marks a read that doesn't run, such as one waiting for its input. */
export const skipToken: unique symbol = Symbol.for("@teak/web/skipToken");
export type SkipToken = typeof skipToken;

/** A paginated read's answer: its pages and what each page was read with. */
export interface InfiniteData<Page, Param = unknown> {
  pageParams: Param[];
  pages: Page[];
}

/** What a read's function gets: the store, its key and, for pages, its page. */
export interface QueryFunctionContext<Param = unknown> {
  client: AppStore;
  pageParam: Param;
  queryKey: QueryKey;
}

export type QueryFunction<Data, Param = unknown> = (
  context: QueryFunctionContext<Param>
) => Effect.Effect<Data, unknown>;

/** One read: its key and how to fetch it (or `skipToken`). */
export interface QueryOptions<Data> {
  queryFn: QueryFunction<Data, undefined> | SkipToken;
  queryKey: QueryKey;
  staleTimeMs?: number;
}

/** A read answered a page at a time. */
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
  | QueryOptions<unknown>
  | InfiniteQueryOptions<unknown, unknown>;

const isInfinite = (
  options: AnyQueryOptions
): options is InfiniteQueryOptions<unknown, unknown> =>
  "getNextPageParam" in options;

/** What a write's hooks get besides its variables: the store. */
export interface MutationContext {
  client: AppStore;
}

export interface MutationOptions<Result, Variables, OnMutate> {
  meta?: unknown;
  mutationFn: (
    variables: Variables,
    context: MutationContext
  ) => Effect.Effect<Result, unknown>;
  mutationKey?: QueryKey;
  onError?: (
    error: unknown,
    variables: Variables,
    onMutateResult: OnMutate | undefined,
    context: MutationContext
  ) => unknown;
  onMutate?: (variables: Variables, context: MutationContext) => OnMutate;
  onSettled?: (
    data: Result | undefined,
    error: unknown,
    variables: Variables,
    onMutateResult: OnMutate | undefined,
    context: MutationContext
  ) => unknown;
  onSuccess?: (
    data: Result,
    variables: Variables,
    onMutateResult: OnMutate | undefined,
    context: MutationContext
  ) => unknown;
  scope?: { id: string };
}

declare const dataTag: unique symbol;

/** A key that remembers what its entry holds, so reads of it are typed. */
export type DataTag<Key, Data> = Key & { readonly [dataTag]?: Data };

/** What a key tagged by `queryOptions` holds. */
export type DataOf<Key> = Key extends { readonly [dataTag]?: infer Data }
  ? Data
  : unknown;

/** One read's options, its key tagged with what it holds. */
export const queryOptions = <Data, const Key extends QueryKey>(options: {
  queryFn: QueryFunction<Data, undefined> | SkipToken;
  queryKey: Key;
}) =>
  options as {
    queryFn: QueryFunction<Data, undefined> | SkipToken;
    queryKey: DataTag<Key, Data>;
  };

/** A paginated read's options, its key tagged with its pages. */
export const infiniteQueryOptions = <Page, Param, const Key extends QueryKey>(
  options: Omit<InfiniteQueryOptions<Page, Param>, "queryKey"> & {
    queryKey: Key;
  }
) =>
  options as Omit<InfiniteQueryOptions<Page, Param>, "queryKey"> & {
    queryKey: DataTag<Key, InfiniteData<Page, Param>>;
  };

/** A write's options, typed. */
export const mutationOptions = <Result, Variables, OnMutate = unknown>(
  options: MutationOptions<Result, Variables, OnMutate>
) => options;

/** An entry's state, as screens read it from its Atom. */
export interface QueryState<Data = unknown> {
  /** Reading the next page of a paginated read. */
  readonly fetchingNextPage: boolean;
  readonly result: AsyncResult.AsyncResult<Data, unknown>;
}

/** What `invalidate`, `cancel` and `findAll` take: a key prefix or a test. */
export interface QueryFilter {
  predicate?: (query: Query) => boolean;
  queryKey?: QueryKey;
}

/** An entry as filters and policies see it. */
export interface Query {
  readonly queryKey: QueryKey;
  readonly state: {
    readonly data: unknown;
    readonly error: unknown;
    readonly status: "error" | "pending" | "success";
  };
}

/** When the store reads again and keeps what it read. */
export interface StorePolicies {
  /** How long an entry no screen shows is kept. */
  readonly gcTimeMs: number;
  /** While an entry is shown, how soon it reads again, if at all. */
  readonly refetchInterval: (query: Query) => number | false;
  /** Whether a read that failed `failures` times tries again. */
  readonly retry: (failures: number, error: unknown) => boolean;
}

/** What the store tells its listeners. */
export type StoreEvent =
  | { readonly type: "mutationStarted"; readonly meta: unknown }
  | { readonly type: "mutationSettled"; readonly meta: unknown }
  | { readonly query: Query; readonly type: "success" };

const byKey = (a: string, b: string) => {
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
};

// Serializes a key the same way whatever order its objects' fields are in.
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

/** Whether `queryKey` starts with `prefix`. */
const startsWith = (queryKey: QueryKey, prefix: QueryKey) =>
  prefix.length <= queryKey.length &&
  prefix.every((part, index) => hashKey([part]) === hashKey([queryKey[index]]));

/** What `result` holds, a failure keeping its last success. */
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

/** The error a failed `result` holds. */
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

/** A read the store stopped waiting for (`cancel`, or a newer read). */
class ReadDropped {
  readonly _tag = "ReadDropped";
}

class Entry {
  readonly atom: Atom.Writable<QueryState>;
  readonly hash: string;
  options: AnyQueryOptions | undefined;
  observers = 0;
  /** Bumped by each read and cancel; an older read's answer is dropped. */
  generation = 0;
  reading: Fiber.Fiber<void, unknown> | undefined;
  pollTimer: ReturnType<typeof setTimeout> | undefined;
  gcTimer: ReturnType<typeof setTimeout> | undefined;
  updatedAt = 0;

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

/** Collects the transferable outline of what an entry read, for SSR. */
export interface DehydratedEntry {
  readonly data: unknown;
  readonly queryKey: QueryKey;
  readonly updatedAt: number;
}

export class AppStore {
  readonly registry: AtomRegistry.AtomRegistry;
  private readonly entries = new Map<string, Entry>();
  private readonly listeners = new Set<(event: StoreEvent) => void>();
  private readonly scopes = new Map<string, Semaphore.Semaphore>();
  private readonly cleanups: (() => void)[] = [];

  readonly policies: StorePolicies;

  constructor(
    policies: StorePolicies,
    options: { registry?: AtomRegistry.AtomRegistry } = {}
  ) {
    this.policies = policies;
    this.registry = options.registry ?? AtomRegistry.make();
  }

  /**
   * Reads every entry on screen again whenever the window regains focus
   * (`Atom.windowFocusSignal`), so a card saved elsewhere (the extension,
   * the API) shows on the way back, and again when the browser is back
   * online. Browser only.
   */
  watchWindowFocus() {
    let first = true;
    this.cleanups.push(
      this.registry.subscribe(
        Atom.windowFocusSignal,
        () => {
          if (first) {
            first = false;
            return;
          }
          this.refetchObserved();
        },
        { immediate: true }
      )
    );
    // Back online after a drop, every screen reads again.
    const online = () => this.refetchObserved();
    window.addEventListener("online", online);
    this.cleanups.push(() => window.removeEventListener("online", online));
  }

  /** Stops watching the window and drops every entry. */
  dispose() {
    for (const cleanup of this.cleanups.splice(0)) {
      cleanup();
    }
    this.clear();
  }

  subscribe(listener: (event: StoreEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event: StoreEvent) {
    for (const listener of this.listeners) {
      listener(event);
    }
  }

  /** The entry for `queryKey`, made on first use. */
  entry(queryKey: QueryKey, options?: AnyQueryOptions): Entry {
    const hash = hashKey(queryKey);
    let entry = this.entries.get(hash);
    if (!entry) {
      entry = new Entry(this, queryKey);
      this.entries.set(hash, entry);
      this.scheduleGc(entry);
    }
    if (options && options.queryFn !== skipToken) {
      entry.options = options;
    }
    return entry;
  }

  /** Every entry whose key starts with the filter's, or passes its test. */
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

  /** An entry's status, answer and error, if there is an entry. */
  getQueryState(queryKey: QueryKey): Query["state"] | undefined {
    return this.entries.get(hashKey(queryKey))?.query.state;
  }

  getQueriesData<Data>(filter: QueryFilter): [QueryKey, Data | undefined][] {
    return this.findAll(filter).map((entry) => [
      entry.queryKey,
      dataOf(entry.state.result) as Data | undefined,
    ]);
  }

  /**
   * Sets what an entry holds, as if it had just been read: an optimistic
   * update, or a test's answer. An updater answering `undefined` changes
   * nothing.
   */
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
    entry.updatedAt = Date.now();
    entry.state = {
      ...entry.state,
      result: AsyncResult.success(next, {
        waiting: AsyncResult.isWaiting(entry.state.result),
      }),
    };
    return next;
  }

  /** A screen starts showing `entry`: it reads again unless it already is. */
  observe(entry: Entry): () => void {
    entry.observers += 1;
    clearTimeout(entry.gcTimer);
    if (
      entry.options &&
      entry.options.queryFn !== skipToken &&
      !isFresh(entry, entry.options.staleTimeMs)
    ) {
      this.start(entry);
    }
    this.schedulePoll(entry);
    return () => {
      entry.observers -= 1;
      if (entry.observers === 0) {
        clearTimeout(entry.pollTimer);
        this.scheduleGc(entry);
      }
    };
  }

  private scheduleGc(entry: Entry) {
    if (typeof window === "undefined") {
      return;
    }
    clearTimeout(entry.gcTimer);
    entry.gcTimer = setTimeout(() => {
      if (entry.observers === 0 && !entry.reading) {
        this.entries.delete(entry.hash);
      }
    }, this.policies.gcTimeMs);
  }

  private schedulePoll(entry: Entry) {
    clearTimeout(entry.pollTimer);
    if (entry.observers === 0 || typeof window === "undefined") {
      return;
    }
    const interval = this.policies.refetchInterval(entry.query);
    if (interval === false) {
      return;
    }
    entry.pollTimer = setTimeout(() => this.start(entry), interval);
  }

  /** Starts reading `entry` again (all its pages), or the read already out. */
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
      : this.readOnce(entry, options.queryFn, undefined);
    return this.run(entry, read);
  }

  /** Reads `entry` again (all its pages); joins a read already out. */
  fetch(entry: Entry): Effect.Effect<void, unknown> {
    return Effect.suspend(() => joined(this.start(entry)));
  }

  /** Reads the page after the last one of a paginated entry. */
  fetchNextPage(entry: Entry): Effect.Effect<void, unknown> {
    return Effect.suspend(() => {
      const options = entry.options;
      const data = dataOf(entry.state.result) as
        | InfiniteData<unknown>
        | undefined;
      if (
        !(options && isInfinite(options) && data) ||
        options.queryFn === skipToken
      ) {
        return Effect.void;
      }
      // A background refresh does not fulfill a scroll request. Wait for
      // its fresh cursor, joining any other request for that next page.
      if (entry.reading) {
        const pending = joined(entry.reading);
        return entry.state.fetchingNextPage
          ? pending
          : Effect.andThen(pending, () => {
              const refreshed = dataOf(entry.state.result) as
                | InfiniteData<unknown>
                | undefined;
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
      entry.state = { ...entry.state, fetchingNextPage: true };
      const read = this.readOnce(entry, queryFn, next).pipe(
        Effect.map(
          (page): InfiniteData<unknown> => ({
            pageParams: [...data.pageParams, next],
            pages: [...data.pages, page],
          })
        )
      );
      return joined(this.run(entry, read));
    });
  }

  /** Whether a paginated entry has a page after its last. */
  hasNextPage(entry: Entry): boolean {
    return hasPageAfter(entry.options, dataOf(entry.state.result));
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
        // 1 s, then 2 s, as long as `retry` allows.
        schedule: Schedule.exponential("1 second"),
        while: (error) => {
          failures += 1;
          return this.policies.retry(failures, error);
        },
      })
    );
  }

  /** Reads every page a paginated entry holds, from its first. */
  private readPages(
    entry: Entry,
    options: InfiniteQueryOptions<unknown, unknown>
  ): Effect.Effect<InfiniteData<unknown>, unknown> {
    const queryFn = options.queryFn as QueryFunction<unknown, unknown>;
    const held = dataOf(entry.state.result) as
      | InfiniteData<unknown>
      | undefined;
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

  /** Runs one read of `entry`, keeping its answer unless it was overtaken. */
  private run(entry: Entry, read: Effect.Effect<unknown, unknown>) {
    const generation = ++entry.generation;
    const before = entry.state;
    entry.state = {
      ...before,
      result: AsyncResult.waiting(before.result),
    };
    const settle = (next: QueryState) => {
      if (generation !== entry.generation) {
        return;
      }
      entry.state = next;
      entry.reading = undefined;
      this.schedulePoll(entry);
    };
    // Detached from whoever asked: a read outlives the screen that started
    // it, and fills the store for the next one.
    const reading = Effect.runFork(
      read.pipe(
        Effect.flatMap((value) =>
          generation === entry.generation
            ? Effect.succeed(value)
            : Effect.fail(new ReadDropped())
        ),
        Effect.matchEffect({
          onFailure: (error) => {
            if (error instanceof ReadDropped) {
              return Effect.void;
            }
            settle({
              fetchingNextPage: false,
              result: AsyncResult.failWithPrevious(error, {
                previous: Option.some(entry.state.result),
              }),
            });
            return Effect.fail(error);
          },
          onSuccess: (value) =>
            Effect.sync(() => {
              entry.updatedAt = Date.now();
              settle({
                fetchingNextPage: false,
                // An answer that didn't change keeps its objects.
                result: AsyncResult.success(
                  replaceEqualDeep(dataOf(entry.state.result), value)
                ),
              });
              this.emit({ query: entry.query, type: "success" });
            }),
        })
      )
    );
    entry.reading = reading;
    reading.addObserver(() => {
      if (entry.reading === reading) {
        entry.reading = undefined;
      }
    });
    return reading;
  }

  /** Reads `options` unless it was read within `staleTimeMs`. */
  prefetch(
    options: AnyQueryOptions,
    staleTimeMs = options.staleTimeMs
  ): Effect.Effect<void> {
    return Effect.suspend(() => {
      const entry = this.entry(options.queryKey, options);
      if (isFresh(entry, staleTimeMs)) {
        return Effect.void;
      }
      return Effect.ignore(this.fetch(entry));
    });
  }

  /** What `options` holds, read first if nothing is there yet. */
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

  /**
   * Reads again every matching entry on screen; the rest when next shown.
   * Its reads start when it runs, and it waits for them, failed or not.
   */
  invalidateQueries(filter: QueryFilter = {}): Effect.Effect<void> {
    return Effect.suspend(() => {
      const shown = this.findAll(filter).filter((entry) => {
        entry.updatedAt = 0;
        return entry.observers > 0;
      });
      const reads = shown.flatMap((entry) => {
        // A newer read replaces one already out, as its answer may predate
        // what was invalidated.
        entry.reading = undefined;
        const read = this.start(entry);
        return read ? [read] : [];
      });
      return Effect.forEach(reads, (read) => Effect.ignore(Fiber.join(read)), {
        concurrency: "unbounded",
        discard: true,
      });
    });
  }

  private refetchObserved() {
    for (const entry of this.entries.values()) {
      if (entry.observers > 0) {
        this.start(entry);
      }
    }
  }

  /**
   * Stops waiting for the matching reads still out: each goes back to what
   * it held before, and a late answer is dropped.
   */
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

  /** Drops every entry. */
  clear() {
    for (const entry of this.entries.values()) {
      clearTimeout(entry.pollTimer);
      clearTimeout(entry.gcTimer);
      entry.generation += 1;
      entry.state = INITIAL;
    }
    this.entries.clear();
  }

  /** Tells the store's listeners a write started (`meta` says what it changes). */
  mutationStarted(meta: unknown) {
    this.emit({ meta, type: "mutationStarted" });
  }

  /** Tells the store's listeners a write settled, failed or not. */
  mutationSettled(meta: unknown) {
    this.emit({ meta, type: "mutationSettled" });
  }

  /**
   * Sends a write once every earlier write of its scope has settled, so
   * writes reach the server in call order; without a scope, at once.
   */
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

  /** What every entry with an answer holds, for the page's HTML. */
  dehydrate(): DehydratedEntry[] {
    return [...this.entries.values()]
      .filter((entry) => AsyncResult.isSuccess(entry.state.result))
      .map((entry) => ({
        data: dataOf(entry.state.result),
        queryKey: entry.queryKey,
        updatedAt: entry.updatedAt,
      }));
  }

  /** Takes in what the server read, unless something newer is here. */
  hydrate(entries: readonly DehydratedEntry[]) {
    for (const { data, queryKey, updatedAt } of entries) {
      const entry = this.entry(queryKey);
      if (entry.updatedAt >= updatedAt) {
        continue;
      }
      entry.updatedAt = updatedAt;
      entry.state = {
        fetchingNextPage: false,
        result: AsyncResult.success(data),
      };
    }
  }
}

const isFresh = (entry: Entry, staleTimeMs = 0) =>
  AsyncResult.isSuccess(entry.state.result) &&
  Date.now() - entry.updatedAt < staleTimeMs;

/**
 * Whether `data`, a paginated read's pages, has a page after its last. A
 * pure function of what the entry holds, so a hook that reads the entry's
 * state recomputes it when a page arrives.
 */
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

/** `result` without its waiting flag. */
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

/** Waits for `read`, if there is one. */
const joined = (read: Fiber.Fiber<void, unknown> | undefined) =>
  read ? Fiber.join(read) : Effect.void;
