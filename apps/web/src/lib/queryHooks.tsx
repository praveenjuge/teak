import {
  type InfiniteData,
  type QueryClient,
  useInfiniteQuery,
  useQueryClient,
  useQuery as useTanStackQuery,
} from "@tanstack/react-query";
import { useHydrated } from "@tanstack/react-router";
import {
  type BetterOmit,
  type FunctionArgs,
  type FunctionReference,
  type FunctionReturnType,
  getFunctionName,
  type OptionalRestArgs,
  type PaginationOptions,
  type PaginationResult,
} from "convex/server";
import { convexToJson, jsonToConvex, type Value } from "convex/values";
import {
  createContext,
  type ReactNode,
  use,
  useContext,
  useMemo,
  useRef,
  useState,
} from "react";
import { callAppFunction } from "./appApi";
import {
  APP_QUERY_ROOT,
  appPagesKey,
  appQueryKey,
  beginWrite,
  endWrite,
  lastWriteEndedAt,
  nextPageParam,
  type PageParam,
  readAppFunction,
  refreshAfterWrite,
} from "./appQueryClient";
import {
  firstPageArgs,
  type QuerySeed,
  querySeedKey,
} from "./firstLoadQueries";
import {
  asOptimisticLocalStore,
  type OptimisticUpdate,
  QueryCacheStore,
} from "./optimisticStore";
import { holdsWorkInProgress } from "./workInProgress";

/** A query's arguments, or "skip" to not run it, as Convex's hooks take. */
type OptionalRestArgsOrSkip<Query extends FunctionReference<"query">> =
  Query["_args"] extends Record<string, never>
    ? [args?: Query["_args"] | "skip"]
    : [args: Query["_args"] | "skip"];

/** A paginated query's loaded items and how far it got, as Convex's. */
export type UsePaginatedQueryResult<Item> = {
  loadMore: (numItems: number) => void;
  results: Item[];
} & (
  | { isLoading: true; status: "LoadingFirstPage" }
  | { isLoading: false; status: "CanLoadMore" }
  | { isLoading: true; status: "LoadingMore" }
  | { isLoading: false; status: "Exhausted" }
);

/** A mutation to call, which can carry an optimistic update. */
export type AppMutation<Mutation extends FunctionReference<"mutation">> = ((
  ...args: OptionalRestArgs<Mutation>
) => Promise<FunctionReturnType<Mutation>>) & {
  withOptimisticUpdate: (
    update: OptimisticUpdate<FunctionArgs<Mutation>>
  ) => AppMutation<Mutation>;
};

/** An action to call. */
export type AppAction<Action extends FunctionReference<"action">> = (
  ...args: OptionalRestArgs<Action>
) => Promise<FunctionReturnType<Action>>;

// Every screen reads and writes the backend through these hooks, over the app
// API (`lib/appApi.ts`) and one TanStack Query cache. They keep the Convex
// hooks' signatures, so a screen reads a query the same way it always has.
//
// Nothing is pushed: a query reads again when its screen mounts, when the
// window regains focus, after every write, every few seconds while it shows
// work still running (a card being processed, a job such as a tag rename or
// an import), and every few seconds for a while after any write, so what a
// write sets off in the background shows up. On a page load, the server's result
// for each first query (its seed) shows until the browser has its own; while a
// component hydrates the hooks render exactly what the server did, since a
// different first render fails hydration and React rebuilds the page.

/** How often a query showing work still running reads again. */
export const PROCESSING_POLL_MS = 2500;

/** How long after a write every query on screen keeps reading again. */
export const AFTER_WRITE_POLL_MS = 20_000;

interface CachedQuery {
  state: { data: unknown };
}

const pollWhileWorking = (query: CachedQuery) =>
  Date.now() - lastWriteEndedAt() < AFTER_WRITE_POLL_MS ||
  holdsWorkInProgress(query.state.data)
    ? PROCESSING_POLL_MS
    : false;

const throwWhenNothingToShow = (_error: Error, query: CachedQuery) =>
  query.state.data === undefined;

class QuerySeeds {
  readonly #values: Map<string, Value>;

  constructor(seeds: readonly QuerySeed[]) {
    // Decoded once, so a seed keeps one identity across renders.
    this.#values = new Map(
      seeds.map(({ args, name, value }) => [
        querySeedKey(name, args),
        jsonToConvex(value),
      ])
    );
  }

  read(name: string, args: Record<string, unknown>) {
    return this.#values.size === 0
      ? undefined
      : this.#values.get(querySeedKey(name, convexToJson(args as Value)));
  }
}

const QuerySeedsContext = createContext<QuerySeeds | null>(null);

/**
 * Gives the screens below the page load's seeds. On a page load they arrive
 * as a promise the server streams, so this suspends until they're in; wrap
 * it in a Suspense boundary.
 */
export function QuerySeedsProvider({
  children,
  seeds,
}: {
  children: ReactNode;
  seeds: readonly QuerySeed[] | Promise<readonly QuerySeed[]>;
}) {
  const loaded = seeds instanceof Promise ? use(seeds) : seeds;
  const [store] = useState(() => new QuerySeeds(loaded));
  return (
    <QuerySeedsContext.Provider value={store}>
      {children}
    </QuerySeedsContext.Provider>
  );
}

const useSeed = (name: string, args: Record<string, unknown> | null) => {
  const seeds = useContext(QuerySeedsContext);
  return args && seeds ? seeds.read(name, args) : undefined;
};

function useAppQuery(
  query: FunctionReference<"query">,
  arg: Record<string, unknown> | "skip" | undefined,
  throwOnError: boolean
) {
  const client = useQueryClient();
  const name = getFunctionName(query);
  const skip = arg === "skip";
  const args = skip ? {} : (arg ?? {});
  const seed = useSeed(name, skip ? null : args);
  const key = appQueryKey(name, args);
  const { data, error } = useTanStackQuery({
    queryKey: key,
    queryFn: () => readAppFunction(client, key, name, args),
    enabled: !skip,
    initialData: seed,
    // A seed is the server's answer from the page load: shown at once, and
    // read again as the screen mounts, as a live query replaced it.
    initialDataUpdatedAt: 0,
    refetchInterval: pollWhileWorking,
    throwOnError: throwOnError ? throwWhenNothingToShow : false,
  });
  const hydrated = useHydrated();
  if (skip) {
    return { data: undefined, error: null };
  }
  // A function may answer null (no owner yet): only a missing answer falls
  // back to the seed.
  return { data: hydrated && data !== undefined ? data : seed, error };
}

export function useQuery<Query extends FunctionReference<"query">>(
  query: Query,
  ...rest: OptionalRestArgsOrSkip<Query>
): FunctionReturnType<Query> | undefined {
  return useAppQuery(
    query,
    rest[0] as Record<string, unknown> | "skip" | undefined,
    true
  ).data as FunctionReturnType<Query> | undefined;
}

/**
 * Like `useQuery`, but a query that fails returns its error instead of
 * throwing it, for a screen that shows the failure in place.
 */
export function useQueryResult<Query extends FunctionReference<"query">>(
  query: Query,
  ...rest: OptionalRestArgsOrSkip<Query>
): FunctionReturnType<Query> | Error | undefined {
  const { data, error } = useAppQuery(
    query,
    rest[0] as Record<string, unknown> | "skip" | undefined,
    false
  );
  return (data === undefined && error ? error : data) as
    | FunctionReturnType<Query>
    | Error
    | undefined;
}

/**
 * A paginated query whose last page may carry a `null` cursor, as Teak's card
 * searches return.
 */
type PageQuery = FunctionReference<
  "query",
  "public",
  { paginationOpts: PaginationOptions },
  BetterOmit<PaginationResult<unknown>, "continueCursor"> & {
    continueCursor: string | null;
  }
>;
type PageQueryArgs<Query extends PageQuery> = BetterOmit<
  FunctionArgs<Query>,
  "paginationOpts"
>;
type PageQueryItem<Query extends PageQuery> =
  FunctionReturnType<Query>["page"][number];
type Page = FunctionReturnType<PageQuery>;

const noLoadMore = () => undefined;
// One object, so its `results` keep their identity across renders: a screen
// that syncs state when its cards change would otherwise loop on the server.
const LOADING_FIRST_PAGE = {
  results: [],
  status: "LoadingFirstPage",
  isLoading: true,
  loadMore: noLoadMore,
};

/** What a screen sees while it hydrates: the server's first page, or loading. */
const seededResult = (firstPage: Page | undefined) => {
  if (!firstPage) {
    return LOADING_FIRST_PAGE;
  }
  return {
    results: firstPage.page,
    status: firstPage.isDone ? "Exhausted" : "LoadingMore",
    isLoading: !firstPage.isDone,
    loadMore: noLoadMore,
  };
};

const pageStatus = (
  pages: InfiniteData<Page, unknown> | undefined,
  hasNextPage: boolean,
  fetchingNextPage: boolean
) => {
  if (!pages) {
    return "LoadingFirstPage";
  }
  if (fetchingNextPage) {
    return "LoadingMore";
  }
  return hasNextPage ? "CanLoadMore" : "Exhausted";
};

export function usePaginatedQuery<Query extends PageQuery>(
  query: Query,
  args: PageQueryArgs<Query> | "skip",
  options: { customPagination?: boolean; initialNumItems: number }
): UsePaginatedQueryResult<PageQueryItem<Query>> {
  const client = useQueryClient();
  const name = getFunctionName(query);
  const skip = args === "skip";
  const baseArgs = skip ? {} : (args as Record<string, unknown>);
  const firstPage = useSeed(
    name,
    skip ? null : firstPageArgs(baseArgs, options.initialNumItems)
  ) as Page | undefined;
  const nextNumItems = useRef(options.initialNumItems);
  const key = appPagesKey(name, baseArgs);
  const result = useInfiniteQuery({
    queryKey: key,
    queryFn: ({ pageParam }) =>
      readAppFunction<Page>(client, key, name, {
        ...baseArgs,
        paginationOpts: pageParam,
      }),
    initialPageParam: {
      cursor: null,
      numItems: options.initialNumItems,
    } as PageParam,
    getNextPageParam: nextPageParam(() => nextNumItems.current),
    enabled: !skip,
    initialData: firstPage
      ? {
          pages: [firstPage],
          pageParams: [{ cursor: null, numItems: options.initialNumItems }],
        }
      : undefined,
    initialDataUpdatedAt: 0,
    refetchInterval: pollWhileWorking,
    throwOnError: throwWhenNothingToShow,
  });
  const { fetchNextPage, hasNextPage, isFetchingNextPage } = result;
  // Undefined until the first page arrives, whatever the overload says.
  const data = result.data as InfiniteData<Page, unknown> | undefined;
  const hydrated = useHydrated();
  const results = useMemo(
    () => data?.pages.flatMap((page) => page.page) ?? [],
    [data]
  );
  if (skip) {
    return LOADING_FIRST_PAGE as UsePaginatedQueryResult<PageQueryItem<Query>>;
  }
  if (!(hydrated && data)) {
    return seededResult(firstPage) as UsePaginatedQueryResult<
      PageQueryItem<Query>
    >;
  }
  const status = pageStatus(data, hasNextPage, isFetchingNextPage);
  return {
    results,
    status,
    isLoading: status === "LoadingMore",
    loadMore: (numItems: number) => {
      nextNumItems.current = numItems;
      if (hasNextPage && !isFetchingNextPage) {
        fetchNextPage().catch(() => undefined);
      }
    },
  } as UsePaginatedQueryResult<PageQueryItem<Query>>;
}

/**
 * Runs a write: shows its optimistic update at once, then reads every query
 * on screen again once the server has it. A failed write puts back what the
 * update changed.
 */
// The last mutation sent, so the next waits for it: as with Convex, a
// client's mutations run in the order they were called, and a slow earlier
// one (a full tag list, say) never lands after a later one.
let lastMutation: Promise<unknown> = Promise.resolve();

// How long a write may take once sent. One that takes longer is stopped and
// fails, and only then does the next write go, so writes never land out of
// order (a tag edit sends the whole list) and one that never answers can't
// hold up every write after it.
export const WRITE_TIMEOUT_MS = 30_000;

/** A write that took longer than `WRITE_TIMEOUT_MS`. */
export class WriteTimeoutError extends Error {
  constructor(name: string) {
    super(`${name} took too long to answer`);
  }
}

/** Sends a write, stopping it once it has taken too long. */
const sendWithTimeout = (name: string, args: Record<string, unknown>) => {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const error = new WriteTimeoutError(name);
      controller.abort(error);
      reject(error);
    }, WRITE_TIMEOUT_MS);
  });
  return Promise.race([
    callAppFunction(name, args, { signal: controller.signal }),
    timedOut,
  ]).finally(() => clearTimeout(timer));
};

/**
 * Sends a mutation once the ones called before it have answered or failed;
 * its time starts as it goes out.
 */
const sendInOrder = (name: string, args: Record<string, unknown>) => {
  const sent = lastMutation.then(() => sendWithTimeout(name, args));
  lastMutation = sent.catch(() => undefined);
  return sent;
};

async function runWrite<Args extends Record<string, Value>>(
  client: QueryClient,
  name: string,
  args: Args,
  { inOrder, update }: { inOrder: boolean; update?: OptimisticUpdate<Args> }
) {
  const write = beginWrite(
    update &&
      ((cache) =>
        update(asOptimisticLocalStore(new QueryCacheStore(cache)), args))
  );
  let store: QueryCacheStore | undefined;
  try {
    if (update) {
      store = new QueryCacheStore(client);
      update(asOptimisticLocalStore(store), args);
    }
    return await (inOrder
      ? sendInOrder(name, args)
      : callAppFunction(name, args));
  } catch (error) {
    store?.restore();
    throw error;
  } finally {
    endWrite(write);
    refreshAfterWrite(client).catch(() => undefined);
  }
}

type AnyMutation = FunctionReference<"mutation">;

const mutationOf = <Mutation extends AnyMutation>(
  client: QueryClient,
  name: string,
  update?: OptimisticUpdate<FunctionArgs<Mutation>>
): AppMutation<Mutation> => {
  const run = (args?: FunctionArgs<Mutation>) =>
    runWrite(client, name, (args ?? {}) as FunctionArgs<Mutation>, {
      inOrder: true,
      update,
    });
  return Object.assign(run, {
    withOptimisticUpdate: (next: OptimisticUpdate<FunctionArgs<Mutation>>) =>
      mutationOf<Mutation>(client, name, next),
  }) as unknown as AppMutation<Mutation>;
};

/** A mutation, called like Convex's: `useMutation(api.cards.createCard)(args)`. */
export function useMutation<Mutation extends AnyMutation>(
  mutation: Mutation
): AppMutation<Mutation> {
  const client = useQueryClient();
  const name = getFunctionName(mutation);
  return useMemo(() => mutationOf<Mutation>(client, name), [client, name]);
}

/**
 * A mutation that only keeps bookkeeping no screen shows, such as an
 * upload's parts: it goes out in order like any mutation, but nothing reads
 * again after it.
 */
export function useBookkeepingMutation<Mutation extends AnyMutation>(
  mutation: Mutation
): (
  ...args: OptionalRestArgs<Mutation>
) => Promise<FunctionReturnType<Mutation>> {
  const name = getFunctionName(mutation);
  return useMemo(
    () =>
      ((args?: FunctionArgs<Mutation>) => sendInOrder(name, args ?? {})) as (
        ...args: OptionalRestArgs<Mutation>
      ) => Promise<FunctionReturnType<Mutation>>,
    [name]
  );
}

/** An action, called like Convex's. Queries on screen read again after it. */
export function useAction<Action extends FunctionReference<"action">>(
  action: Action
): AppAction<Action> {
  const client = useQueryClient();
  const name = getFunctionName(action);
  return useMemo(
    () =>
      ((args?: FunctionArgs<Action>) =>
        runWrite(client, name, (args ?? {}) as FunctionArgs<Action>, {
          inOrder: false,
        })) as unknown as AppAction<Action>,
    [client, name]
  );
}

/**
 * An action that changes nothing on screen, such as a signed link or a list
 * from WorkOS, or that only stores what `refreshes` reads (a search
 * ranking): it isn't a write, so it neither holds back reads nor sets every
 * query on screen reading again, and only `refreshes` reads again after it.
 */
export function useReadAction<Action extends FunctionReference<"action">>(
  action: Action,
  { refreshes = [] }: { refreshes?: readonly FunctionReference<"query">[] } = {}
): AppAction<Action> {
  const client = useQueryClient();
  const name = getFunctionName(action);
  const refreshed = refreshes.map((query) => getFunctionName(query)).join(",");
  return useMemo(() => {
    const names = new Set(refreshed ? refreshed.split(",") : []);
    return (async (args?: FunctionArgs<Action>) => {
      try {
        return await callAppFunction(
          name,
          (args ?? {}) as Record<string, Value>
        );
      } finally {
        if (names.size > 0) {
          client
            .invalidateQueries({
              predicate: (query) =>
                query.queryKey[0] === APP_QUERY_ROOT &&
                names.has(String(query.queryKey[1])),
            })
            .catch(() => undefined);
        }
      }
    }) as unknown as AppAction<Action>;
  }, [client, name, refreshed]);
}
