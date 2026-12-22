import {
  Cause,
  Effect,
  Exit,
  Fiber,
  Option,
  Schedule,
  Semaphore,
} from "effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Reactivity from "effect/reactivity/Reactivity";
import { replaceEqualDeep } from "./replaceEqualDeep";

/**
 * The app's data store, on Effect Atoms. Every read the screens make (a
 * `/v1` operation and its input, `lib/appQueries.ts`) is an entry keyed by
 * its key, `["app", <operation ID>, <input>, ...]`, whose state is an
 * `AsyncResult` in a writable Atom of the store's `AtomRegistry`: screens
 * read it through `lib/appStore/ui.ts`, so a change redraws exactly the ones
 * that show it.
 *
 * The store decides when an entry reads again: when a screen starts
 * showing it, when the window regains focus, while its answer shows work
 * in progress (`refetchInterval`) and when a write it depends on settles
 * (`invalidate`). Writes run in call order per scope (`runMutation`).
 * A read is an Effect: it retries on a `Schedule` unless the API refused
 * it, and one that a newer read or a cancel overtook is dropped.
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
  | QueryOptions<unknown>
  | InfiniteQueryOptions<unknown, unknown>;

const isInfinite = (
  options: AnyQueryOptions
): options is InfiniteQueryOptions<unknown, unknown> =>
  "getNextPageParam" in options;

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

export const mutationOptions = <Result, Variables, OnMutate = unknown>(
  options: MutationOptions<Result, Variables, OnMutate>
) => options;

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

export interface StorePolicies {
  readonly gcTimeMs: number;
  /**
   * The `Reactivity` keys a read shows, such as `"tags"` for the tag list:
   * `invalidateKeys` with one of them reads it again.
   */
  readonly keysOf?: (queryKey: QueryKey) => readonly string[] | undefined;
  readonly refetchInterval: (query: Query) => number | false;
  readonly retry: (failures: number, error: unknown) => boolean;
}

export type StoreEvent =
  | {
      readonly meta: unknown;
      readonly type: "mutationStarted";
      readonly variables?: unknown;
    }
  | {
      readonly failed?: boolean;
      readonly meta: unknown;
      readonly result?: unknown;
      readonly type: "mutationSettled";
      readonly variables?: unknown;
    }
  | { readonly query: Query; readonly type: "success" };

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

class ReadDropped {
  readonly _tag = "ReadDropped";
}

class Entry {
  readonly atom: Atom.Writable<QueryState>;
  readonly hash: string;
  options: AnyQueryOptions | undefined;
  observers = 0;
  generation = 0;
  /** The read a change overtook while nothing on screen waited for it. */
  overtaken = -1;
  reading: Fiber.Fiber<void, unknown> | undefined;
  pollTimer: ReturnType<typeof setTimeout> | undefined;
  gcTimer: ReturnType<typeof setTimeout> | undefined;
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

export class AppStore {
  readonly registry: AtomRegistry.AtomRegistry;
  /** Key-based invalidation: see `StorePolicies.keysOf`. */
  readonly reactivity: Reactivity.Reactivity = Effect.runSync(Reactivity.make);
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
    this.registry.set(appStoreAtom, this);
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
    const online = () => this.refetchObserved();
    window.addEventListener("online", online);
    this.cleanups.push(() => window.removeEventListener("online", online));
  }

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

  entry(queryKey: QueryKey, options?: AnyQueryOptions): Entry {
    const hash = hashKey(queryKey);
    let entry = this.entries.get(hash);
    if (!entry) {
      entry = new Entry(this, queryKey);
      this.entries.set(hash, entry);
      const keys = this.policies.keysOf?.(queryKey);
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
      entry.updatedAt = Date.now();
    }
    entry.state = {
      ...entry.state,
      result: AsyncResult.success(next, {
        waiting: AsyncResult.isWaiting(entry.state.result),
      }),
    };
    return next;
  }

  observe(entry: Entry): () => void {
    entry.observers += 1;
    clearTimeout(entry.gcTimer);
    if (entry.overtaken === entry.generation) {
      entry.reading = undefined;
    }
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
        entry.unregister?.();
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

  fetch(entry: Entry): Effect.Effect<void, unknown> {
    return Effect.suspend(() => joined(this.start(entry)));
  }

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
      const read = this.readOnce(entry, queryFn, next).pipe(
        Effect.map(
          (page): InfiniteData<unknown> => ({
            pageParams: [...data.pageParams, next],
            pages: [...data.pages, page],
          })
        )
      );
      return joined(this.run(entry, read, { fetchingNextPage: true }));
    });
  }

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
        schedule: Schedule.exponential("1 second"),
        while: (error) => {
          failures += 1;
          return this.policies.retry(failures, error);
        },
      })
    );
  }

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

  private run(
    entry: Entry,
    read: Effect.Effect<unknown, unknown>,
    showing: Partial<QueryState> = {}
  ) {
    const generation = ++entry.generation;
    let begin: () => void = () => undefined;
    const begun = Effect.callback<void>((resume) => {
      begin = () => resume(Effect.void);
    });
    const settle = (next: QueryState) => {
      if (generation !== entry.generation) {
        return;
      }
      entry.state = next;
      entry.reading = undefined;
      this.schedulePoll(entry);
    };
    const reading = Effect.runFork(
      begun.pipe(
        Effect.andThen(read),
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
              entry.updatedAt = entry.overtaken === generation ? 0 : Date.now();
              settle({
                fetchingNextPage: false,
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
    // Only now that the read is known: this redraws what shows the entry at
    // once, and an Atom rebuilt by that observes it again. Finding no read
    // under way it would start one, which redraws it, without end.
    entry.state = {
      ...entry.state,
      ...showing,
      result: AsyncResult.waiting(entry.state.result),
    };
    begin();
    return reading;
  }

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

  invalidateQueries(filter: QueryFilter = {}): Effect.Effect<void> {
    return Effect.suspend(() => {
      const shown = this.findAll(filter).filter((entry) => {
        markStale(entry);
        return entry.observers > 0;
      });
      const reads = shown.flatMap((entry) => {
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
      clearTimeout(entry.pollTimer);
      clearTimeout(entry.gcTimer);
      entry.generation += 1;
      entry.state = INITIAL;
    }
    this.entries.clear();
  }

  mutationStarted(meta: unknown, variables?: unknown) {
    this.emit({ meta, type: "mutationStarted", variables });
  }

  /** A write ended: with its answer, or `failed` when it didn't land. */
  mutationSettled(
    meta: unknown,
    outcome: { failed?: boolean; result?: unknown; variables?: unknown } = {}
  ) {
    this.emit({ ...outcome, meta, type: "mutationSettled" });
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
      entry.state = {
        fetchingNextPage: false,
        result: AsyncResult.success(data),
      };
    }
  }
}

const markStale = (entry: Entry) => {
  entry.updatedAt = 0;
  if (entry.observers === 0 && entry.reading) {
    entry.overtaken = entry.generation;
  }
};

const isFresh = (entry: Entry, staleTimeMs = 0) =>
  AsyncResult.isSuccess(entry.state.result) &&
  Date.now() - entry.updatedAt < staleTimeMs;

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
export const mutation = <Result, Variables, OnMutate>(
  store: AppStore,
  options: MutationOptions<Result, Variables, OnMutate>,
  variables: Variables
): Effect.Effect<Result, unknown> =>
  Effect.suspend(() => {
    const context: MutationContext = { client: store };
    store.mutationStarted(options.meta, variables);
    const onMutateResult = options.onMutate?.(variables, context);
    return store
      .inScope(
        options.scope?.id,
        Effect.suspend(() => options.mutationFn(variables, context))
      )
      .pipe(
        Effect.onExit((exit) =>
          Effect.sync(() => {
            if (Exit.isSuccess(exit)) {
              options.onSuccess?.(
                exit.value,
                variables,
                onMutateResult,
                context
              );
              store.mutationSettled(options.meta, {
                result: exit.value,
                variables,
              });
              options.onSettled?.(
                exit.value,
                null,
                variables,
                onMutateResult,
                context
              );
              return;
            }
            const error = Cause.squash(exit.cause);
            options.onError?.(error, variables, onMutateResult, context);
            store.mutationSettled(options.meta, { failed: true, variables });
            options.onSettled?.(
              undefined,
              error,
              variables,
              onMutateResult,
              context
            );
          })
        )
      );
  });
