import { type LibraryChange, libraryChanges } from "@teak/api/live";
import { Effect, Stream } from "effect";
import { Socket } from "effect/socket";
import { appCall } from "./appApi";
import { refreshLiveQueries, writeState, writesIdle } from "./appQueryClient";
import type { AppStore, Query } from "./appStore/store";
import {
  knownCards,
  mergedCard,
  patchCards,
  readingNewCards,
  staleAfter,
} from "./cardRefresh";
import type { ClientCard } from "./cardTypes";
import { showLiveCounts } from "./liveCounts";
import { localLibraryChanged, readsLocally } from "./localLibrary/reader";
import { READ_KEYS, ReadKey } from "./readKeys";
import { refusalOf } from "./v1Errors";

// Live library updates: the account's vault says over a WebSocket which
// cards and tables a write changed (`@teak/api/live`), and the store reads
// again only what shows them. Loaded on its own once someone is signed in;
// it takes what it needs from the app as arguments, so its chunk holds only
// the socket and doesn't split the app's own modules into more chunks.

const APP_QUERY_ROOT = "app";

export interface LiveLibraryOptions {
  /** The API base, such as `https://teakvault.com/api`. */
  readonly apiBase: string;
  readonly onLive: (up: boolean) => void;
  /** The signed-in person's access token, or null when signed out. */
  readonly token: Effect.Effect<string | null>;
}

const ACCOUNT_READS: ReadonlySet<string> = new Set([
  "getBilling",
  "getEmailSaving",
  "listApiKeys",
  "listConnections",
]);

const ONE_CARD_READS: ReadonlySet<string> = new Set([
  "getCard",
  "getCardLinkCheck",
  "getCardSimilarSummary",
  "listCardBacklinks",
  "listCardLinkTargets",
  "listHighlights",
]);

const CARD_LISTS = ["listCards", "listLibraryCards"];

const TABLE_READS: Readonly<Record<string, readonly string[]>> = {
  card_links: ["getCardLinkCheck", "listCardBacklinks", "listCardLinkTargets"],
  export_jobs: ["getLatestExport"],
  folder_cards: ["getFolder", "listFolders", ...CARD_LISTS],
  folder_rule_runs: ["getFolderRuleRun", "previewFolderRule"],
  folders: ["getFolder", "listFolders", "previewFolderRule", ...CARD_LISTS],
  highlights: ["listHighlights"],
  import_jobs: ["getLatestImport", "listImportFailures"],
  link_paste_jobs: ["getLinkPaste"],
  tag_operations: ["getLatestTagOperation", "getTagOperation", "getTagSummary"],
};

const stringsOf = (value: unknown, into: Set<string>, depth = 0) => {
  if (typeof value === "string") {
    into.add(value);
  } else if (value && typeof value === "object" && depth < 4) {
    for (const nested of Object.values(value)) {
      stringsOf(nested, into, depth + 1);
    }
  }
  return into;
};

/**
 * Whether a read shows something `change` wrote. A table the app doesn't
 * know reads everything again, as a resync does.
 */
export const showsChange =
  (change: LibraryChange) =>
  ({ queryKey }: Query): boolean => {
    const [root, operation, args] = queryKey as [unknown, string, unknown];
    if (root !== APP_QUERY_ROOT) {
      return false;
    }
    if (change.resync) {
      return true;
    }
    for (const table of change.tables) {
      if (table === "card_opens") {
        const input = args as { query?: { sort?: string } } | undefined;
        if (CARD_LISTS.includes(operation) && input?.query?.sort === "opened") {
          return true;
        }
        continue;
      }
      const reads = TABLE_READS[table];
      if (!reads || reads.includes(operation)) {
        return true;
      }
    }
    if (change.cardIds.length === 0 || ACCOUNT_READS.has(operation)) {
      return false;
    }
    if (!ONE_CARD_READS.has(operation)) {
      return true;
    }
    const named = stringsOf(args, new Set());
    return change.cardIds.some((id) => named.has(id));
  };

/** The most cards one change patches; more read everything again. */
export const MAX_PATCHED_CARDS = 25;

const KEYED_TABLES: ReadonlySet<string> = new Set(
  Object.values(READ_KEYS).flat()
);

/** Tables whose rows decide which cards a list holds. */
const LIST_TABLES: ReadonlySet<string> = new Set([
  ReadKey.folders,
  ReadKey.folderCards,
]);

/**
 * What a change to a card can touch besides the card, unknown here. The card
 * count and the folders come with the change (`liveCounts.ts`).
 */
const CARD_KEYS = [
  ReadKey.cardLinks,
  ReadKey.hidden,
  ReadKey.tags,
  ReadKey.topSites,
  ReadKey.trash,
];

const isList = (operation: string) => CARD_LISTS.includes(operation);

const operationOf = ({ queryKey }: Query) =>
  queryKey[0] === APP_QUERY_ROOT ? String(queryKey[1]) : "";

/**
 * Whether `card` changes nothing `was` shows but its edit time: the echo of
 * this tab's own write, already on screen through its optimistic update.
 */
const showsAlready = (was: ClientCard, card: ClientCard) => {
  const merged = mergedCard(was, card) as Record<string, unknown>;
  const held = was as Record<string, unknown>;
  return Object.keys(held).every(
    (name) =>
      name === "updatedAt" ||
      JSON.stringify(held[name]) === JSON.stringify(merged[name])
  );
};

/**
 * Reads again what `matches` picks, except the lists the local card
 * library answers: it reads the change itself, then those lists again.
 */
const refreshServerReads = (
  store: AppStore,
  matches: (query: Query) => boolean
) =>
  refreshLiveQueries(
    store,
    (query) => !readsLocally(query.queryKey) && matches(query)
  );

/** The card as Teak has it now: `null` once it's gone for good. */
const readCard = (cardId: string) =>
  appCall("getCard", {
    params: { cardId },
    query: { includeTrashed: true },
  }).pipe(
    Effect.map((card) => card as unknown as ClientCard),
    Effect.catchIf(
      (error) => refusalOf(error)?.status === 404,
      () => Effect.succeed(null)
    ),
    Effect.timeout("3 seconds")
  );

/** The cards a change brought along: `null` for one deleted for good. */
const broughtCards = (
  change: LibraryChange
): ReadonlyMap<string, ClientCard | null> => {
  const brought = new Map<string, ClientCard | null>();
  for (const card of (change.cards ?? []) as readonly ClientCard[]) {
    brought.set(card.id, card);
  }
  for (const id of change.deletedIds ?? []) {
    brought.set(id, null);
  }
  return brought;
};

/**
 * Brings the cards a change names up to date where they show: each comes with
 * the change (`brought`), or else is read by itself, and is patched in, and only the reads `staleAfter` picks (a
 * list it now enters, a list its move reorders, a text search) read again.
 * An echo of this tab's own write finds the card as it already shows, and
 * reads nothing more. A card that can't be read reads everything again.
 */
export const patchLiveCards = (
  store: AppStore,
  changedIds: readonly string[],
  brought: ReadonlyMap<string, ClientCard | null> = new Map()
) =>
  Effect.gen(function* () {
    // A card this tab just made is being read and put in place already.
    const cardIds = changedIds.filter((id) => !readingNewCards.has(id));
    if (cardIds.length === 0) {
      return;
    }
    const fallback = (query: Query) =>
      showsChange({ cardIds: [...cardIds], resync: false, tables: [] })(query);
    if (cardIds.length > MAX_PATCHED_CARDS) {
      yield* refreshServerReads(store, fallback);
      return;
    }
    const before = knownCards(store, cardIds);
    const started = writeState(store, [APP_QUERY_ROOT, "getCard"]);
    const read = yield* Effect.forEach(
      cardIds,
      (id) => {
        const card = brought.get(id);
        return card === undefined ? readCard(id) : Effect.succeed(card);
      },
      { concurrency: 5 }
    ).pipe(Effect.option);
    const now = writeState(store, [APP_QUERY_ROOT, "getCard"]);
    if (read._tag === "None" || now.epoch !== started.epoch) {
      yield* refreshServerReads(store, fallback);
      return;
    }
    const after = new Map<string, ClientCard | null>();
    let unchanged = true;
    for (const [index, cardId] of cardIds.entries()) {
      const card = read.value[index] ?? null;
      const was = before.get(cardId);
      if (card && was && card.updatedAt < was.updatedAt) {
        after.set(cardId, was);
        continue;
      }
      after.set(cardId, card);
      unchanged &&= Boolean(card && was && showsAlready(was, card));
    }
    patchCards(store, after);
    if (unchanged) {
      return;
    }
    yield* store.invalidateKeys(CARD_KEYS);
    const stale = staleAfter({ after, before, cardIds });
    const named = (query: Query) =>
      ONE_CARD_READS.has(operationOf(query)) &&
      operationOf(query) !== "getCard" &&
      showsChange({ cardIds: [...cardIds], resync: false, tables: [] })(query);
    yield* refreshServerReads(store, (query) => stale(query) || named(query));
  });

/**
 * What one live change reads again: everything after a resync or a table
 * Teak doesn't know, the reads keyed by each table it does know (and the
 * lists for folder changes), and the cards it names through
 * `patchLiveCards`. A card change that arrives while this tab's own card
 * write runs waits for it, and is then read: the write's answer would race
 * it, and the card it brought may be from before the write.
 */
export const applyLiveChange = (
  store: AppStore,
  change: LibraryChange,
  waiting: Set<string>
) =>
  Effect.gen(function* () {
    const unknownTable = change.tables.some(
      (table) => table !== "card_opens" && !KEYED_TABLES.has(table)
    );
    const brought = broughtCards(change);
    localLibraryChanged(
      !(change.resync || unknownTable) &&
        change.cardIds.every((id) => brought.has(id))
        ? brought
        : undefined
    );
    if (change.resync || unknownTable) {
      yield* refreshServerReads(store, showsChange(change));
      return;
    }
    yield* store.invalidateKeys(showLiveCounts(store, change));
    if (change.tables.length > 0) {
      const lists = change.tables.some((table) => LIST_TABLES.has(table));
      const opened = change.tables.includes("card_opens");
      yield* refreshServerReads(
        store,
        (query) =>
          isList(operationOf(query)) &&
          (lists ||
            (opened &&
              (query.queryKey[2] as { query?: { sort?: string } } | undefined)
                ?.query?.sort === "opened"))
      );
    }
    if (change.cardIds.length === 0) {
      return;
    }
    if (writeState(store, [APP_QUERY_ROOT, "getCard"]).running > 0) {
      for (const cardId of change.cardIds) {
        waiting.add(cardId);
      }
      return;
    }
    yield* patchLiveCards(store, change.cardIds, brought);
  });

export const followLibrary = (
  store: AppStore,
  { apiBase, onLive, token }: LiveLibraryOptions
) =>
  Effect.gen(function* () {
    const waiting = new Set<string>();
    yield* writesIdle(store).pipe(
      Stream.runForEach(() =>
        Effect.suspend(() => {
          const cardIds = [...waiting];
          waiting.clear();
          return Effect.forkScoped(patchLiveCards(store, cardIds));
        })
      ),
      Effect.forkScoped({ startImmediately: true })
    );
    yield* libraryChanges({ apiBase, cards: true, token }).pipe(
      Stream.runForEach((change) =>
        Effect.gen(function* () {
          if (change.resync) {
            onLive(true);
          }
          yield* applyLiveChange(store, change, waiting);
        })
      )
    );
  }).pipe(
    Effect.scoped,
    Effect.ensuring(Effect.sync(() => onLive(false))),
    Effect.provide(Socket.layerWebSocketConstructorGlobal),
    Effect.withSpan("live.followLibrary")
  );
