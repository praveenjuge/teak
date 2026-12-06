import {
  type Mutation,
  MutationCache,
  type Query,
  QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import { AppError } from "@teak/shared/appError";
import { holdsWorkInProgress, refreshWhenWorkSettles } from "./workInProgress";

/**
 * The cache every screen reads the app API through (`lib/appQueries.ts`
 * builds the options; `lib/queries/` names them per module). Every key
 * starts with `APP_QUERY_ROOT`.
 */
export const APP_QUERY_ROOT = "app";

/**
 * What a mutation changes on screen, read by the one `MutationCache`
 * handler below once it settles:
 * - `"all"` (the default): every query on screen reads again, and reads
 *   that raced it can't overwrite its optimistic update.
 * - `"none"`: nothing reads again (a signed link, an upload's parts).
 * - a list of keys: only those queries read again (a search ranking).
 */
export type Invalidates = "all" | "none" | readonly QueryKey[];

declare module "@tanstack/react-query" {
  interface Register {
    mutationMeta: { invalidates?: Invalidates };
  }
}

const invalidatesOf = (mutation: Mutation<unknown, unknown, unknown>) =>
  mutation.meta?.invalidates ?? "all";

/** A mutation that changes what screens show. */
export const isWrite = (mutation: Mutation<unknown, unknown, unknown>) =>
  invalidatesOf(mutation) === "all";

/** How often a query showing work still running reads again. */
export const PROCESSING_POLL_MS = 2500;

/** How long after a write every query on screen keeps reading again. */
export const AFTER_WRITE_POLL_MS = 20_000;

// Bumped as each write starts and settles, so a read can tell one happened
// while it was out; counted here rather than with `isMutating`, which still
// counts a write while its own refresh starts.
let writeEpoch = 0;
let writesRunning = 0;
let writeEndedAt = Number.NEGATIVE_INFINITY;

/** Where writes stand, to compare before and after a read. */
export const writeState = () => ({ epoch: writeEpoch, running: writesRunning });

/**
 * What a write sets off in the background (a card's processing, a job) shows
 * up without a reload: a query reads again every few seconds while its answer
 * shows work running, and every query does for a while after any write.
 */
const pollWhileWorking = (query: Query) =>
  Date.now() - writeEndedAt < AFTER_WRITE_POLL_MS ||
  holdsWorkInProgress(query.state.data)
    ? PROCESSING_POLL_MS
    : false;

const shouldRetry = (failures: number, error: unknown) =>
  !(error instanceof AppError) && failures < 2;

const refreshAfter = (
  client: QueryClient,
  mutation: Mutation<unknown, unknown, unknown>
) => {
  const invalidates = invalidatesOf(mutation);
  if (invalidates === "none") {
    return;
  }
  if (invalidates === "all") {
    writeEpoch += 1;
    writesRunning -= 1;
    writeEndedAt = Date.now();
    // Every query on screen reads again; the rest when next shown.
    client
      .invalidateQueries({ queryKey: [APP_QUERY_ROOT] })
      .catch(() => undefined);
    return;
  }
  for (const queryKey of invalidates) {
    client.invalidateQueries({ queryKey }).catch(() => undefined);
  }
};

export const makeQueryClient = () => {
  const mutationCache = new MutationCache({
    onMutate: (_variables, mutation) => {
      if (isWrite(mutation)) {
        writeEpoch += 1;
        writesRunning += 1;
      }
    },
    // Failed or not, what's on screen reads again: a failed write may have
    // changed part of it, and its optimistic update was rolled back.
    onSettled: (_data, _error, _variables, _result, mutation) =>
      refreshAfter(client, mutation),
  });
  const client: QueryClient = new QueryClient({
    mutationCache,
    defaultOptions: {
      queries: {
        // Nothing is pushed: a screen reads again whenever it mounts or the
        // window regains focus, so a card saved elsewhere (the extension,
        // the API) shows on the way back.
        staleTime: 0,
        refetchOnWindowFocus: true,
        refetchInterval: pollWhileWorking,
        retry: shouldRetry,
        // A failed read throws to the screen's error boundary only when
        // there is nothing to show; otherwise the last answer stays.
        throwOnError: (_error, query) => query.state.data === undefined,
      },
      // A write fails at once when offline, as a plain request would,
      // instead of waiting unseen for the network.
      mutations: { retry: false, networkMode: "always" },
    },
  });
  return client;
};

let browserClient: QueryClient | undefined;

/**
 * The browser keeps one cache for the page's life. The server makes one per
 * render, so one person's answers never reach another's page.
 */
export const getQueryClient = (): QueryClient => {
  if (typeof window === "undefined") {
    return makeQueryClient();
  }
  if (!browserClient) {
    browserClient = makeQueryClient();
    refreshWhenWorkSettles(
      browserClient,
      (query) => query.queryKey[0] === APP_QUERY_ROOT
    );
  }
  return browserClient;
};
