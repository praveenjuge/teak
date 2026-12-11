import { Effect } from "effect";
import { AppStore, type Query, type QueryKey } from "./appStore/store";
import { refusalOf } from "./v1Errors";
import { holdsWorkInProgress, refreshWhenWorkSettles } from "./workInProgress";

/**
 * The store every screen reads the app API through (`lib/appStore/`, on
 * Effect Atoms; `lib/appQueries.ts` builds the options; `lib/queries/`
 * names them per module), and its policies. Every key starts with
 * `APP_QUERY_ROOT`.
 */
export const APP_QUERY_ROOT = "app";

/**
 * What a write changes on screen, read by the store's one listener below
 * once it settles:
 * - `"all"` (the default): every query on screen reads again, and reads
 *   that raced it can't overwrite its optimistic update.
 * - `"none"`: nothing reads again (a signed link, an upload's parts).
 * - `"card-state"`: card lists and details after a favorite or pin changes.
 * - a list of keys: only those queries read again (a search ranking).
 */
export type Invalidates = "all" | "none" | "card-state" | readonly QueryKey[];

/** What a write tells the store: what it changes on screen. */
export interface WriteMeta {
  invalidates?: Invalidates;
}

const invalidatesOf = (meta: unknown): Invalidates =>
  (meta as WriteMeta | undefined)?.invalidates ?? "all";

/** How often a query showing work still running reads again. */
export const PROCESSING_POLL_MS = 2500;

/** How often running work reads again while live updates are on. */
export const LIVE_POLL_MS = 15_000;

// Whether the live library socket is up (`lib/liveLibrary.ts`): the vault
// then tells the app what changed, so polling slows down.
let liveLibrary = false;

/** Set by the live library as its socket comes up and goes away. */
export const setLiveLibrary = (up: boolean) => {
  liveLibrary = up;
};

/** How long after a write every query on screen keeps reading again. */
export const AFTER_WRITE_POLL_MS = 20_000;

// Bumped as each write starts and settles, so a read can tell one happened
// while it was out; counted here rather than with `isMutating`, which still
// counts a write while its own refresh starts.
let writeEpoch = 0;
let writesRunning = 0;
let cardWriteEpoch = 0;
let cardWritesRunning = 0;
let writeEndedAt = Number.NEGATIVE_INFINITY;

const CARD_STATE_READS = new Set([
  "getCard",
  "getHiddenCards",
  "listCards",
  "listLibraryCards",
]);

const readsCardState = (queryKey: QueryKey) =>
  queryKey[0] === APP_QUERY_ROOT && CARD_STATE_READS.has(String(queryKey[1]));

/** Where writes stand, to compare before and after a read. */
export const writeState = (queryKey: QueryKey) => {
  const cards = readsCardState(queryKey);
  return {
    epoch: writeEpoch + (cards ? cardWriteEpoch : 0),
    running: writesRunning + (cards ? cardWritesRunning : 0),
  };
};

/**
 * What a write sets off in the background (a card's processing, a job) shows
 * up without a reload: a query reads again every few seconds while its answer
 * shows work running, and every query does for a while after any write.
 */
const pollWhileWorking = (query: Query) => {
  if (liveLibrary) {
    // The vault says when work finishes; a slow poll only covers a socket
    // that dropped without the app noticing yet.
    return holdsWorkInProgress(query.state.data) ? LIVE_POLL_MS : false;
  }
  return Date.now() - writeEndedAt < AFTER_WRITE_POLL_MS ||
    holdsWorkInProgress(query.state.data)
    ? PROCESSING_POLL_MS
    : false;
};

const shouldRetry = (failures: number, error: unknown) =>
  refusalOf(error) === undefined && failures <= 2;

type MatchesQuery = (query: Query) => boolean;

const pendingRefresh = new WeakMap<AppStore, MatchesQuery[]>();

/** Merge the HTTP write's refresh with the vault's notification of it. */
export const refreshLiveQueries = (
  store: AppStore,
  predicate: MatchesQuery
) => {
  if (!liveLibrary) {
    Effect.runFork(store.invalidateQueries({ predicate }));
    return;
  }
  const pending = pendingRefresh.get(store);
  if (pending) {
    pending.push(predicate);
    return;
  }
  const batch = [predicate];
  pendingRefresh.set(store, batch);
  setTimeout(() => {
    pendingRefresh.delete(store);
    Effect.runFork(
      store.invalidateQueries({
        predicate: (query) => batch.some((matches) => matches(query)),
      })
    );
  }, 100);
};

const refreshAfter = (store: AppStore, meta: unknown) => {
  const invalidates = invalidatesOf(meta);
  if (invalidates === "none") {
    return;
  }
  if (invalidates === "all") {
    writeEpoch += 1;
    writesRunning -= 1;
    writeEndedAt = Date.now();
    // Every read on screen reads again; the rest when next shown.
    refreshLiveQueries(store, ({ queryKey }) => queryKey[0] === APP_QUERY_ROOT);
    return;
  }
  if (invalidates === "card-state") {
    cardWriteEpoch += 1;
    cardWritesRunning -= 1;
    refreshLiveQueries(store, ({ queryKey }) => readsCardState(queryKey));
    return;
  }
  for (const queryKey of invalidates) {
    Effect.runFork(store.invalidateQueries({ queryKey }));
  }
};

/** The app's store with its policies, for one page (or one server render). */
export const makeAppStore = (policies: { retry?: false } = {}): AppStore => {
  const store = new AppStore({
    // A screen that comes back within five minutes shows what it had while
    // it reads again.
    gcTimeMs: 5 * 60_000,
    refetchInterval: pollWhileWorking,
    // A server render doesn't wait for retries: the browser reads again.
    retry:
      policies.retry === false || typeof window === "undefined"
        ? () => false
        : shouldRetry,
  });
  store.subscribe((event) => {
    if (event.type === "mutationStarted") {
      const invalidates = invalidatesOf(event.meta);
      if (invalidates === "all") {
        writeEpoch += 1;
        writesRunning += 1;
      } else if (invalidates === "card-state") {
        cardWriteEpoch += 1;
        cardWritesRunning += 1;
      }
    } else if (event.type === "mutationSettled") {
      // Failed or not, what's on screen reads again: a failed write may
      // have changed part of it, and its optimistic update was rolled back.
      refreshAfter(store, event.meta);
    }
  });
  return store;
};

let browserStore: AppStore | undefined;

/**
 * The browser keeps one store for the page's life. The server makes one per
 * render, so one person's answers never reach another's page.
 */
export const getAppStore = (): AppStore => {
  if (typeof window === "undefined") {
    return makeAppStore();
  }
  if (!browserStore) {
    browserStore = makeAppStore();
    browserStore.watchWindowFocus();
    refreshWhenWorkSettles(
      browserStore,
      (query) => query.queryKey[0] === APP_QUERY_ROOT
    );
  }
  return browserStore;
};
