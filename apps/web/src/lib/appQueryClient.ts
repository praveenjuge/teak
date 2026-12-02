import { QueryClient, type QueryKey } from "@tanstack/react-query";
import { ConvexError } from "convex/values";
import { callAppFunction } from "./appApi";
import { refreshWhenWorkSettles } from "./workInProgress";

/**
 * The cache every screen reads the app API through. A query's key is
 * `["app", <function name>, <args>]`; a paginated query keeps its pages under
 * `["app", <function name>, <args without paginationOpts>, "pages"]`.
 */
export const APP_QUERY_ROOT = "app";
const PAGES = "pages";

export const appQueryKey = (name: string, args: Record<string, unknown>) =>
  [APP_QUERY_ROOT, name, args] as const;

export const appPagesKey = (name: string, args: Record<string, unknown>) =>
  [APP_QUERY_ROOT, name, args, PAGES] as const;

export const isPagesKey = (key: QueryKey): boolean => key[3] === PAGES;

/** One page request: Convex's `paginationOpts` without its page id. */
export interface PageParam {
  cursor: string | null;
  numItems: number;
}

export interface PageResult {
  continueCursor: string | null;
  isDone: boolean;
}

/** The request for the page after `last`, or none once it was the last. */
export const nextPageParam =
  (numItems: number | (() => number)) =>
  (last: PageResult): PageParam | undefined =>
    last.isDone || last.continueCursor === null
      ? undefined
      : {
          cursor: last.continueCursor,
          numItems: typeof numItems === "number" ? numItems : numItems(),
        };

/**
 * A read that started before a write (or while one was running) and came
 * back after it: its answer may predate the write, so it must not replace
 * what the write's optimistic update shows. The write's own refetch follows.
 */
export class StaleReadError extends Error {
  constructor() {
    super("A newer write is on its way");
  }
}

/** Applies a write's optimistic update to the given cache. */
export type PendingWrite = (client: QueryClient) => void;

// Bumped as each write starts and ends, so a read can tell one happened.
let writeEpoch = 0;
const writesInFlight = new Set<{ apply?: PendingWrite }>();
let writeEndedAt = Number.NEGATIVE_INFINITY;

/** When the last write finished, for reading again in its wake. */
export const lastWriteEndedAt = () => writeEndedAt;

/** Marks a write as running; pass what it returns to `endWrite`. */
export const beginWrite = (apply?: PendingWrite) => {
  const write = { apply };
  writeEpoch += 1;
  writesInFlight.add(write);
  return write;
};

export const endWrite = (write: { apply?: PendingWrite }) => {
  writeEpoch += 1;
  writesInFlight.delete(write);
  writeEndedAt = Date.now();
};

/**
 * A first answer that arrived while writes were running, with their
 * optimistic updates applied, as Convex replays them on every answer until
 * the server confirms the write: the answer may predate the writes.
 */
function withWritesInFlight<Result>(key: QueryKey, result: Result): Result {
  const updates = [...writesInFlight].flatMap(({ apply }) =>
    apply ? [apply] : []
  );
  if (updates.length === 0) {
    return result;
  }
  const pages = isPagesKey(key);
  // Never collected on a timer: it goes when this function returns.
  const scratch = new QueryClient({
    defaultOptions: { queries: { gcTime: Number.POSITIVE_INFINITY } },
  });
  scratch.setQueryData(
    key,
    pages
      ? { pageParams: [{ cursor: null, numItems: 0 }], pages: [result] }
      : result
  );
  for (const apply of updates) {
    apply(scratch);
  }
  const data = scratch.getQueryData<unknown>(key);
  return (pages ? (data as { pages: Result[] }).pages[0] : data) as Result;
}

// A read a write keeps overtaking gives up reading again after this many.
const MAX_READS = 3;

/**
 * Runs a read, refusing an answer a write may have overtaken. With an answer
 * already cached, that one stays and the write's refresh follows. With none,
 * an answer that lands while writes still run gets their optimistic updates;
 * one that lands after a write finished is read again, since it may predate
 * that write.
 */
export async function readAppFunction<Result>(
  client: QueryClient,
  key: QueryKey,
  name: string,
  args: Record<string, unknown>
): Promise<Result> {
  for (let read = 1; ; read += 1) {
    const epoch = writeEpoch;
    const quiet = writesInFlight.size === 0;
    const result = await callAppFunction<Result>(name, args);
    if (quiet && epoch === writeEpoch) {
      return result;
    }
    if (client.getQueryData(key) !== undefined) {
      throw new StaleReadError();
    }
    if (writesInFlight.size > 0 || read >= MAX_READS) {
      return withWritesInFlight(key, result);
    }
  }
}

const shouldRetry = (failures: number, error: unknown) =>
  !(error instanceof ConvexError || error instanceof StaleReadError) &&
  failures < 2;

const makeQueryClient = () =>
  new QueryClient({
    defaultOptions: {
      queries: {
        // Nothing is pushed any more: a screen reads again whenever it mounts
        // or the window regains focus, and after every write, so a card saved
        // elsewhere (the extension, the API) shows on the way back. A route's
        // prefetch that just finished is read once more as its screen mounts.
        staleTime: 0,
        refetchOnWindowFocus: true,
        retry: shouldRetry,
      },
      mutations: { retry: false },
    },
  });

let browserClient: QueryClient | undefined;

/**
 * The browser keeps one cache for the page's life. The server makes one per
 * render, so one person's seeds never reach another's page.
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

/** After a write, every query on screen reads again; the rest when shown. */
export const refreshAfterWrite = (client: QueryClient) =>
  client.invalidateQueries({ queryKey: [APP_QUERY_ROOT] });
