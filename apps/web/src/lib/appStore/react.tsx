import { useAtomValue } from "@effect/atom-react";
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import { Cause, Effect, Exit } from "effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
} from "react";
import { resource, useScoped } from "@/lib/scoped";
import { replaceEqualDeep } from "./replaceEqualDeep";
import {
  type AppStore,
  dataOf,
  errorOf,
  hasPageAfter,
  type InfiniteData,
  type InfiniteQueryOptions,
  type MutationContext,
  type MutationOptions,
  type Query,
  type QueryKey,
  type QueryOptions,
  runRejecting,
  skipToken,
} from "./store";

/**
 * Screens read the app's data store (`store.ts`) through these hooks. Each
 * read's state is an Atom, read with `@effect/atom-react`'s `useAtomValue`
 * from the store's registry, so a screen re-renders only when what it reads
 * changes. Their options and answers keep the shape screens already use:
 * `data`, `status`, `error`, pages and `mutateAsync`.
 */

const AppStoreContext = createContext<AppStore | null>(null);

/** Gives the screens below `store`, and its Atom registry. */
export function AppStoreProvider({
  children,
  store,
}: {
  children: ReactNode;
  store: AppStore;
}) {
  return (
    <AppStoreContext.Provider value={store}>
      <RegistryContext.Provider value={store.registry}>
        {children}
      </RegistryContext.Provider>
    </AppStoreContext.Provider>
  );
}

/** The app's data store. */
export function useAppStore(): AppStore {
  const store = useContext(AppStoreContext);
  if (!store) {
    throw new Error("useAppStore needs an AppStoreProvider above it");
  }
  return store;
}

type ThrowOnError = boolean | ((error: unknown, query: Query) => boolean);

// A failed read throws to the screen's error boundary only when there is
// nothing to show; otherwise the last answer stays.
const throwsWhenEmpty: ThrowOnError = (_error, query) =>
  query.state.data === undefined;

type Placeholder<Data> = (
  previous: Data | undefined,
  previousQuery: { queryKey: QueryKey } | undefined
) => Data | undefined;

interface ReadOptions<Data, Selected> {
  placeholderData?: Placeholder<Data>;
  select?: (data: Data) => Selected;
  throwOnError?: ThrowOnError;
}

export interface QueryResult<Selected> {
  data: Selected | undefined;
  error: Error | null;
  isFetching: boolean;
  isLoading: boolean;
  isPending: boolean;
  isPlaceholderData: boolean;
  isSuccess: boolean;
  status: "error" | "pending" | "success";
}

export interface InfiniteQueryResult<Selected> extends QueryResult<Selected> {
  /** Starts reading the next page; a failure shows in the read's state. */
  fetchNextPage: () => void;
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
}

/** Reads one entry: its state, the screen counted as showing it. */
function useEntry<Data, Selected>(
  options: (QueryOptions<Data> | InfiniteQueryOptions<unknown, unknown>) &
    ReadOptions<Data, Selected>
) {
  const store = useAppStore();
  const skipped = options.queryFn === skipToken;
  const entry = store.entry(options.queryKey, options as never);
  const state = useAtomValue(entry.atom);

  useScoped(
    () => resource(() => (skipped ? undefined : store.observe(entry))),
    [store, entry, skipped]
  );

  const raw = dataOf(state.result) as Data | undefined;
  // The last answer this screen showed, for `placeholderData`.
  const last = useRef<{ data: Data; queryKey: QueryKey } | undefined>(
    undefined
  );
  useScoped(() =>
    Effect.sync(() => {
      if (raw !== undefined) {
        last.current = { data: raw, queryKey: options.queryKey };
      }
    })
  );

  const pending = AsyncResult.isInitial(state.result);
  const placeholder =
    pending && options.placeholderData
      ? options.placeholderData(last.current?.data, last.current)
      : undefined;
  const shown = raw === undefined ? placeholder : raw;

  const { select } = options;
  const selectedRef = useRef<Selected | undefined>(undefined);
  const selected = useMemo(() => {
    if (shown === undefined) {
      return;
    }
    const next = select ? select(shown) : (shown as unknown as Selected);
    return replaceEqualDeep(selectedRef.current, next);
  }, [shown, select]);
  useScoped(() =>
    Effect.sync(() => {
      selectedRef.current = selected;
    })
  );

  const fetching = AsyncResult.isWaiting(state.result);
  const failed = AsyncResult.isFailure(state.result);
  const error = errorOf(state.result);
  const isPlaceholderData = raw === undefined && placeholder !== undefined;
  let status: QueryResult<Selected>["status"] = "pending";
  if (failed) {
    status = "error";
  } else if (!pending || isPlaceholderData) {
    status = "success";
  }

  const throwOnError = options.throwOnError ?? throwsWhenEmpty;
  if (failed && !fetching) {
    const query: Query = {
      queryKey: options.queryKey,
      state: { data: raw, error, status: "error" },
    };
    if (
      typeof throwOnError === "function"
        ? throwOnError(error, query)
        : throwOnError
    ) {
      throw error;
    }
  }

  const result: QueryResult<Selected> = {
    data: selected,
    error: error as Error | null,
    isFetching: fetching,
    isLoading: status === "pending" && fetching,
    isPending: status === "pending",
    isPlaceholderData,
    isSuccess: status === "success",
    status,
  };
  return { entry, result, state, store };
}

/** One read, re-rendering as its answer changes. */
export function useQuery<Data, Selected = Data>(
  options: QueryOptions<Data> & ReadOptions<Data, Selected>
): QueryResult<Selected> {
  return useEntry(options).result;
}

/** A read answered a page at a time. */
export function useInfiniteQuery<
  Page,
  Param,
  Selected = InfiniteData<Page, Param>,
>(
  options: InfiniteQueryOptions<Page, Param> &
    ReadOptions<InfiniteData<Page, Param>, Selected>
): InfiniteQueryResult<Selected> {
  const { entry, result, state, store } = useEntry(
    options as unknown as InfiniteQueryOptions<unknown, unknown> &
      ReadOptions<InfiniteData<Page, Param>, Selected>
  );
  const fetchNextPage = useCallback(() => {
    Effect.runFork(store.fetchNextPage(entry));
  }, [store, entry]);
  return {
    ...result,
    fetchNextPage,
    // From the state this hook reads, not the store: React Compiler caches
    // a call on `store` and `entry`, which stay the same as pages arrive.
    hasNextPage:
      !result.isPlaceholderData &&
      hasPageAfter(options as never, dataOf(state.result)),
    isFetchingNextPage: state.fetchingNextPage,
  };
}

/**
 * One write through `store`, its hooks around it: the optimistic update
 * first, then the call in its scope's turn, then success or error (an
 * interrupted write is undone like a failed one) and settled.
 */
export const mutation = <Result, Variables, OnMutate>(
  store: AppStore,
  options: MutationOptions<Result, Variables, OnMutate>,
  variables: Variables
): Effect.Effect<Result, unknown> =>
  Effect.suspend(() => {
    const context: MutationContext = { client: store };
    store.mutationStarted(options.meta);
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
              store.mutationSettled(options.meta);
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
            store.mutationSettled(options.meta);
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

interface MutationState<Result, Variables> {
  data: Result | undefined;
  error: unknown;
  status: "error" | "idle" | "pending" | "success";
  variables: Variables | undefined;
}

const IDLE: MutationState<never, never> = {
  data: undefined,
  error: null,
  status: "idle",
  variables: undefined,
};

export interface MutationResult<Result, Variables>
  extends MutationState<Result, Variables> {
  isError: boolean;
  isIdle: boolean;
  isPending: boolean;
  isSuccess: boolean;
  /** Sends the write and forgets it: its state shows how it went. */
  mutate: (variables: Variables) => void;
  /**
   * `run` for Promise code, rejecting with what the call failed with.
   * @deprecated Use `run`; this goes once the last caller has moved.
   */
  mutateAsync: (variables: Variables) => Promise<Result>;
  reset: () => void;
  /** The write as an Effect, for handlers that act on its answer. */
  run: (variables: Variables) => Effect.Effect<Result, unknown>;
}

/**
 * A write, for event handlers: `run` is it as an Effect, failing with what
 * the call failed with; `mutate` fires it.
 */
export function useMutation<Result, Variables, OnMutate = unknown>(
  options: MutationOptions<Result, Variables, OnMutate>
): MutationResult<Result, Variables> {
  const store = useAppStore();
  const [state, setState] = useState<MutationState<Result, Variables>>(IDLE);
  const optionsRef = useRef(options);
  useScoped(() =>
    Effect.sync(() => {
      optionsRef.current = options;
    })
  );
  // Only the latest call's outcome shows.
  const latest = useRef(0);

  const run = useCallback(
    (variables: Variables) =>
      Effect.suspend(() => {
        const call = ++latest.current;
        setState({
          data: undefined,
          error: null,
          status: "pending",
          variables,
        });
        return mutation(store, optionsRef.current, variables).pipe(
          Effect.onExit((exit) =>
            Effect.sync(() => {
              if (call !== latest.current) {
                return;
              }
              setState(
                Exit.isSuccess(exit)
                  ? {
                      data: exit.value,
                      error: null,
                      status: "success",
                      variables,
                    }
                  : {
                      data: undefined,
                      error: Cause.squash(exit.cause),
                      status: "error",
                      variables,
                    }
              );
            })
          )
        );
      }),
    [store]
  );
  const mutate = useCallback(
    (variables: Variables) => {
      Effect.runFork(run(variables));
    },
    [run]
  );
  const mutateAsync = useCallback(
    (variables: Variables) => runRejecting(run(variables)),
    [run]
  );
  const reset = useCallback(() => {
    latest.current += 1;
    setState(IDLE);
  }, []);

  return {
    ...state,
    isError: state.status === "error",
    isIdle: state.status === "idle",
    isPending: state.status === "pending",
    isSuccess: state.status === "success",
    mutate,
    mutateAsync,
    reset,
    run,
  };
}
