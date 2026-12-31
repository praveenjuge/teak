import { Effect, Stream } from "effect";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import {
  AppStore,
  type Query,
  hashKey,
  type QueryKey,
  type WriteOutcome,
} from "./appStore/store";
import { ReadKey, readKeysOf } from "./readKeys";
import { refusalOf } from "./v1Errors";
import { holdsWorkInProgress, refreshWhenWorkSettles } from "./workInProgress";

export const APP_QUERY_ROOT = "app";

/**
 * What a write reads again once it settles:
 *
 * - `"all"` (the default): every query on screen; reads that raced it can't
 *   overwrite its optimistic update.
 * - `"none"`: nothing (a signed link, an upload's parts).
 * - `"card-state"`: card lists and details after a favorite or pin changes.
 * - a list of keys: only those queries.
 * - a `CardWriteRefresh`: the changed cards are patched where they show, and
 *   only reads that can't be patched read again.
 */
export type Invalidates =
  "all" | "none" | "card-state" | readonly QueryKey[] | CardWriteRefresh;

/** A card write's own refresh: see `cardWrite` in `lib/cardRefresh.ts`. */
export interface CardWriteRefresh {
  readonly kind: "cards";
  /** Once it settled: patches the cards and says which reads run again. */
  readonly settled: (
    store: AppStore,
    outcome: WriteOutcome
  ) => Effect.Effect<(query: Query) => boolean>;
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

export const AFTER_WRITE_POLL_MS = 20_000;

/**
 * Whether the vault says over its socket what changes (`liveLibrary.ts`), so
 * the store hardly needs to ask.
 */
const liveAtom = Atom.make(false).pipe(Atom.keepAlive);

export const setLiveLibrary = (store: AppStore, up: boolean) =>
  store.registry.set(liveAtom, up);

/**
 * What a card write needn't read itself while the vault tells the app of its
 * changes: word of the write brings these along (`liveCounts.ts`).
 */
const TOLD_LIVE: ReadonlySet<string> = new Set([
  ReadKey.cardCount,
  ReadKey.folderCards,
]);

/** Reads again what shows `keys`, less what the vault is about to tell. */
export const invalidateAfterWrite = (
  store: AppStore,
  keys: readonly string[]
): Effect.Effect<void> =>
  Effect.suspend(() =>
    store.invalidateKeys(
      store.registry.get(liveAtom)
        ? keys.filter((key) => !TOLD_LIVE.has(key))
        : keys
    )
  );

export interface WriteState {
  /** Moves on as a write starts and as it settles. */
  readonly epoch: number;
  readonly running: number;
}

/** The writes that change every read, and those that change cards alone. */
type WriteKind = "all" | "cards";

const NO_WRITES: WriteState = { epoch: 0, running: 0 };

const writesAtom = Atom.make({
  all: NO_WRITES,
  cards: NO_WRITES,
  /** When a write that changes every read last settled. */
  endedAt: Number.NEGATIVE_INFINITY,
}).pipe(Atom.keepAlive);

const countWrite = (store: AppStore, kind: WriteKind, more: 1 | -1) =>
  store.registry.update(writesAtom, (writes) => ({
    ...writes,
    [kind]: {
      epoch: writes[kind].epoch + 1,
      running: writes[kind].running + more,
    },
    ...(kind === "all" && more < 0 ? { endedAt: store.now() } : {}),
  }));

/**
 * Each time a write settles with no other running, for a live change that
 * arrived while one ran (`lib/liveLibrary.ts`).
 */
export const writesIdle = (store: AppStore): Stream.Stream<void> =>
  AtomRegistry.toStream(store.registry, writesAtom).pipe(
    Stream.filter(({ all, cards }) => all.running + cards.running === 0),
    Stream.map(() => undefined)
  );

const CARD_LISTS: QueryKey = [APP_QUERY_ROOT, "listLibraryCards"];

const CARD_STATE_READS = new Set([
  "getCard",
  "getHiddenCards",
  "listCards",
  "listLibraryCards",
]);

/** A read that shows cards' own state: lists, pins and details. */
export const readsCardState = (queryKey: QueryKey) =>
  queryKey[0] === APP_QUERY_ROOT && CARD_STATE_READS.has(String(queryKey[1]));

export const writeState = (store: AppStore, queryKey: QueryKey): WriteState => {
  const { all, cards } = store.registry.get(writesAtom);
  return readsCardState(queryKey)
    ? {
        epoch: all.epoch + cards.epoch,
        running: all.running + cards.running,
      }
    : all;
};

const pollWhileWorking = (query: Query, store: AppStore) => {
  const { registry } = store;
  if (registry.get(liveAtom)) {
    return holdsWorkInProgress(query.state.data) ? LIVE_POLL_MS : false;
  }
  return store.now() - registry.get(writesAtom).endedAt < AFTER_WRITE_POLL_MS ||
    holdsWorkInProgress(query.state.data)
    ? PROCESSING_POLL_MS
    : false;
};

const shouldRetry = (failures: number, error: unknown) =>
  refusalOf(error) === undefined && failures <= 2;

/**
 * Reads again what `predicate` picks. While the vault tells the app of its
 * changes, a write and the vault's word of it read once between them.
 */
export const refreshLiveQueries = (
  store: AppStore,
  predicate: (query: Query) => boolean
): Effect.Effect<void> =>
  Effect.suspend(() =>
    store.registry.get(liveAtom)
      ? store.refreshSoon(predicate)
      : store.refresh({ predicate })
  );

const kindOf = (invalidates: Invalidates): WriteKind | null => {
  if (invalidates === "all") {
    return "all";
  }
  return invalidates === "card-state" || isCardWrite(invalidates)
    ? "cards"
    : null;
};

const started = (store: AppStore, meta: unknown, variables: unknown) => {
  const invalidates = invalidatesOf(meta);
  const kind = kindOf(invalidates);
  if (kind) {
    countWrite(store, kind, 1);
  }
  if (isCardWrite(invalidates)) {
    invalidates.started(store, variables);
  }
};

/** The reads whose answers a write under way threw away, by key. */
const thrownAway = new WeakMap<AppStore, Set<string>>();

const readThrownAway = (store: AppStore) =>
  Effect.suspend(() => {
    const keys = thrownAway.get(store);
    if (!keys || writeState(store, CARD_LISTS).running > 0) {
      return Effect.void;
    }
    thrownAway.delete(store);
    return store.refreshSoon(({ queryKey }) => keys.has(hashKey(queryKey)));
  });

/**
 * For a read that kept what's on screen, because a write was under way: reads
 * it again once none is. That write may have nothing to do with what the
 * answer brought, so its own refresh can leave this read out.
 */
export const readAfterWrites = (store: AppStore, queryKey: QueryKey) =>
  Effect.suspend(() => {
    const keys = thrownAway.get(store) ?? new Set();
    thrownAway.set(store, keys.add(hashKey(queryKey)));
    return readThrownAway(store);
  });

const settled = (store: AppStore, meta: unknown, outcome: WriteOutcome) =>
  Effect.gen(function* () {
    const invalidates = invalidatesOf(meta);
    if (invalidates === "none") {
      return;
    }
    const kind = kindOf(invalidates);
    if (kind) {
      countWrite(store, kind, -1);
      yield* readThrownAway(store);
    }
    if (invalidates === "all") {
      yield* refreshLiveQueries(
        store,
        ({ queryKey }) => queryKey[0] === APP_QUERY_ROOT
      );
    } else if (isCardWrite(invalidates) && !outcome.failed) {
      yield* refreshLiveQueries(
        store,
        yield* invalidates.settled(store, outcome)
      );
    } else if (kind === "cards") {
      yield* refreshLiveQueries(store, ({ queryKey }) =>
        readsCardState(queryKey)
      );
    } else {
      yield* Effect.forEach(
        invalidates as readonly QueryKey[],
        (queryKey) => store.refresh({ queryKey }),
        { discard: true }
      );
    }
  });

/**
 * Opens a store with the app's policies. The browser keeps one for the
 * page's life; the server makes one per render, so one person's answers
 * never reach another's page.
 */
export const makeAppStore = (policies: { retry?: false } = {}) =>
  AppStore.make({
    gcTimeMs: 5 * 60_000,
    keysOf: readKeysOf,
    refetchInterval: pollWhileWorking,
    // A server render doesn't wait for retries: the browser reads again.
    retry:
      policies.retry === false || typeof window === "undefined"
        ? () => false
        : shouldRetry,
    writes: {
      epoch: (store, queryKey) =>
        readsCardState(queryKey) ? writeState(store, queryKey).epoch : 0,
      settled,
      started,
    },
  });

/** Keeps what the browser shows up to date while the page is open. */
export const followAppStore = (store: AppStore) =>
  Effect.andThen(
    store.followWindow,
    refreshWhenWorkSettles(
      store,
      (query) => query.queryKey[0] === APP_QUERY_ROOT
    )
  );
