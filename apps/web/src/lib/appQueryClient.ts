import { Effect } from "effect";
import { AppStore, type Query, type QueryKey } from "./appStore/store";
import { readKeysOf } from "./readKeys";
import { refusalOf } from "./v1Errors";
import { holdsWorkInProgress, refreshWhenWorkSettles } from "./workInProgress";

export const APP_QUERY_ROOT = "app";

/**
 * What a write changes on screen, read by the store's one listener below
 * once it settles:
 * - `"all"` (the default): every query on screen reads again, and reads
 *   that raced it can't overwrite its optimistic update.
 * - `"none"`: nothing reads again (a signed link, an upload's parts).
 * - `"card-state"`: card lists and details after a favorite or pin changes.
 * - a list of keys: only those queries read again (a search ranking).
 * - a `CardWriteRefresh` (`lib/cardRefresh.ts`): the cards a write changed
 *   are patched where they show, and only the reads that can't be patched
 *   read again.
 */
export type Invalidates =
  | "all"
  | "none"
  | "card-state"
  | readonly QueryKey[]
  | CardWriteRefresh;

export interface WriteOutcome {
  readonly failed?: boolean;
  readonly result?: unknown;
  readonly variables?: unknown;
}

/** A card write's own refresh: see `cardWrite` in `lib/cardRefresh.ts`. */
export interface CardWriteRefresh {
  readonly kind: "cards";
  /** Once it settled: patches the cards and says which reads run again. */
  readonly settled: (
    store: AppStore,
    outcome: WriteOutcome
  ) => (query: Query) => boolean;
  /** Before its optimistic update: notes the cards as they were. */
  readonly started: (store: AppStore, variables: unknown) => void;
}

const isCardWrite = (
  invalidates: Invalidates
): invalidates is CardWriteRefresh =>
  typeof invalidates === "object" &&
  !Array.isArray(invalidates) &&
  (invalidates as CardWriteRefresh).kind === "cards";

export interface WriteMeta {
  invalidates?: Invalidates;
}

const invalidatesOf = (meta: unknown): Invalidates =>
  (meta as WriteMeta | undefined)?.invalidates ?? "all";

export const PROCESSING_POLL_MS = 2500;

export const LIVE_POLL_MS = 15_000;

let liveLibrary = false;

export const setLiveLibrary = (up: boolean) => {
  liveLibrary = up;
};

export const AFTER_WRITE_POLL_MS = 20_000;

let writeEpoch = 0;
let writesRunning = 0;
let cardWriteEpoch = 0;
let cardWritesRunning = 0;
let writeEndedAt = Number.NEGATIVE_INFINITY;
const cardWritesIdle = new Set<() => void>();

/**
 * Calls `listener` each time the last running card write settles, for a
 * live change that arrived while one ran (`lib/liveLibrary.ts`).
 */
export const whenCardWritesIdle = (listener: () => void) => {
  cardWritesIdle.add(listener);
  return () => {
    cardWritesIdle.delete(listener);
  };
};

const CARD_STATE_READS = new Set([
  "getCard",
  "getHiddenCards",
  "listCards",
  "listLibraryCards",
]);

/** A read that shows cards' own state: lists, pins and details. */
export const readsCardState = (queryKey: QueryKey) =>
  queryKey[0] === APP_QUERY_ROOT && CARD_STATE_READS.has(String(queryKey[1]));

export const writeState = (queryKey: QueryKey) => {
  const cards = readsCardState(queryKey);
  return {
    epoch: writeEpoch + (cards ? cardWriteEpoch : 0),
    running: writesRunning + (cards ? cardWritesRunning : 0),
  };
};

const pollWhileWorking = (query: Query) => {
  if (liveLibrary) {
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

const refreshAfter = (
  store: AppStore,
  meta: unknown,
  outcome: WriteOutcome
) => {
  const invalidates = invalidatesOf(meta);
  if (invalidates === "none") {
    return;
  }
  if (invalidates === "all") {
    writeEpoch += 1;
    writesRunning -= 1;
    writeEndedAt = Date.now();
    refreshLiveQueries(store, ({ queryKey }) => queryKey[0] === APP_QUERY_ROOT);
    return;
  }
  if (invalidates === "card-state") {
    cardWriteEpoch += 1;
    cardWritesRunning -= 1;
    refreshLiveQueries(store, ({ queryKey }) => readsCardState(queryKey));
    return;
  }
  if (isCardWrite(invalidates)) {
    cardWriteEpoch += 1;
    cardWritesRunning -= 1;
    const stale = outcome.failed
      ? ({ queryKey }: Query) => readsCardState(queryKey)
      : invalidates.settled(store, outcome);
    refreshLiveQueries(store, stale);
    return;
  }
  for (const queryKey of invalidates) {
    Effect.runFork(store.invalidateQueries({ queryKey }));
  }
};

export const makeAppStore = (policies: { retry?: false } = {}): AppStore => {
  const store = new AppStore({
    gcTimeMs: 5 * 60_000,
    keysOf: readKeysOf,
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
      } else if (isCardWrite(invalidates)) {
        cardWriteEpoch += 1;
        cardWritesRunning += 1;
        invalidates.started(store, event.variables);
      }
    } else if (event.type === "mutationSettled") {
      refreshAfter(store, event.meta, event);
      if (writesRunning + cardWritesRunning === 0) {
        for (const listener of cardWritesIdle) {
          listener();
        }
      }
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
