import {
  type InfiniteData,
  type QueryClient,
  useInfiniteQuery,
  useQueryClient,
  useQuery as useTanStackQuery,
} from "@tanstack/react-query";
import { useHydrated } from "@tanstack/react-router";
import type { OptimisticUpdate } from "convex/browser";
import type {
  OptionalRestArgsOrSkip,
  ReactAction,
  ReactMutation,
  UsePaginatedQueryResult,
} from "convex/react";
import {
  type BetterOmit,
  type FunctionArgs,
  type FunctionReference,
  type FunctionReturnType,
  getFunctionName,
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
import { isCardProcessing } from "@/components/cards/cardDisplay";
import { callAppFunction } from "./appApi";
import {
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
import { asOptimisticLocalStore, QueryCacheStore } from "./optimisticStore";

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

// The statuses of a job still running: a tag operation, a folder rule run,
// an import or export, a link check or paste.
const RUNNING_STATUSES = new Set([
  "importing",
  "in_progress",
  "parsing",
  "pending",
  "queued",
  "running",
  "undoing",
  "uploading",
]);

/**
 * Whether a query's answer shows a card being processed, a job running, or
 * a summary about to be rebuilt (`isRefreshing`).
 */
export const holdsWorkInProgress = (value: unknown, depth = 0): boolean => {
  if (depth > 4 || !value || typeof value !== "object") {
    return false;
  }
  if (Array.isArray(value)) {
    return value.some((item) => holdsWorkInProgress(item, depth + 1));
  }
  const record = value as Record<string, unknown>;
  if ("processingStatus" in record) {
    return isCardProcessing(record as Parameters<typeof isCardProcessing>[0]);
  }
  if (
    record.isRefreshing === true ||
    (typeof record.status === "string" && RUNNING_STATUSES.has(record.status))
  ) {
    return true;
  }
  return holdsWorkInProgress(record.page ?? record.pages, depth + 1);
};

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
async function runWrite<Args extends Record<string, Value>>(
  client: QueryClient,
  name: string,
  args: Args,
  update?: OptimisticUpdate<Args>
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
    return await callAppFunction(name, args);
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
): ReactMutation<Mutation> => {
  const run = (args?: FunctionArgs<Mutation>) =>
    runWrite(client, name, (args ?? {}) as FunctionArgs<Mutation>, update);
  return Object.assign(run, {
    withOptimisticUpdate: (next: OptimisticUpdate<FunctionArgs<Mutation>>) =>
      mutationOf<Mutation>(client, name, next),
  }) as unknown as ReactMutation<Mutation>;
};

/** A mutation, called like Convex's: `useMutation(api.cards.createCard)(args)`. */
export function useMutation<Mutation extends AnyMutation>(
  mutation: Mutation
): ReactMutation<Mutation> {
  const client = useQueryClient();
  const name = getFunctionName(mutation);
  return useMemo(() => mutationOf<Mutation>(client, name), [client, name]);
}

/** An action, called like Convex's. Queries on screen read again after it. */
export function useAction<Action extends FunctionReference<"action">>(
  action: Action
): ReactAction<Action> {
  const client = useQueryClient();
  const name = getFunctionName(action);
  return useMemo(
    () =>
      ((args?: FunctionArgs<Action>) =>
        runWrite(
          client,
          name,
          (args ?? {}) as FunctionArgs<Action>
        )) as unknown as ReactAction<Action>,
    [client, name]
  );
}
