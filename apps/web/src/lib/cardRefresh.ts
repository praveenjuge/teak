import type { CardListSort } from "@teak/shared/search/sort";
import { Effect } from "effect";
import type { PageParam, V1Page } from "./appQueries";
import {
  type CardWriteRefresh,
  invalidateAfterWrite,
  readsCardState,
  refreshLiveQueries,
  writeState,
} from "./appQueryClient";
import type { AppStore, InfiniteData, Query, QueryKey } from "./appStore/store";
import {
  addCardToSearchQueries,
  cachedCard,
  cardMatchesSearchQuery,
  updateCardsInSearchQueries,
} from "./cardQueryOptimisticUpdates";
import type { ClientCard } from "./cardTypes";
import type { LibraryQuery } from "./librarySearch";
import { localLibraryChanged } from "./localLibrary/reader";
import { readNewCard } from "./newCard";
import { addWaitingNote } from "./waitingNotes";

/**
 * Keeps the screens right after a card changes without reading every list
 * again. The card is patched where it shows; a read runs again only when Teak
 * can't tell its answer from here: a list the card now enters, one whose order
 * the change moves, a text search. The app's own writes and the live socket's
 * changes both use it.
 */

const APP = "app";
const GRID_EXCERPT_LENGTH = 1200;

type CardPages = InfiniteData<V1Page<ClientCard>, PageParam>;

export interface CardsChanged {
  /** The cards as they now are, where known; `null` for one that's gone. */
  readonly after: ReadonlyMap<string, ClientCard | null>;
  /** The cards as they were before the change, where known. */
  readonly before: ReadonlyMap<string, ClientCard>;
  readonly cardIds: readonly string[];
}

const argsOf = (queryKey: QueryKey) =>
  queryKey[2] as
    | { params?: { cardId?: string }; query?: Record<string, unknown> }
    | undefined;

const libraryQueryOf = (queryKey: QueryKey): LibraryQuery =>
  (argsOf(queryKey)?.query ?? {}) as LibraryQuery;

/** Whether the change can move a card that's already in a list in `sort`. */
const ordersBy = (
  sort: CardListSort | undefined,
  before: ClientCard,
  after: ClientCard
): boolean => {
  switch (sort) {
    case "title":
      return before.title !== after.title;
    case "site":
      return before.url !== after.url;
    case "updated":
      return true;
    case "oldest":
    case "newest":
    case undefined:
      return (
        (before.savedAt ?? before.createdAt) !==
        (after.savedAt ?? after.createdAt)
      );
    default:
      return false;
  }
};

const listShows = (data: CardPages | undefined, cardId: string) =>
  data?.pages.some((page) => page.items.some((item) => item.id === cardId)) ??
  false;

/** Whether a `listLibraryCards` read must run again for `change`. */
const libraryListStale = (
  query: Query,
  { after, before, cardIds }: CardsChanged
): boolean => {
  const data = query.state.data as CardPages | undefined;
  if (!Array.isArray(data?.pages)) {
    return true;
  }
  const search = libraryQueryOf(query.queryKey);
  // The server matches words and meaning; a change can bring a card in
  // or take it out where Teak can't check from here.
  if (search.q?.trim() || search.folderQuery !== undefined) {
    return true;
  }
  for (const cardId of cardIds) {
    const now = after.get(cardId);
    if (now === undefined) {
      return true;
    }
    const shown = listShows(data, cardId);
    if (now === null) {
      continue;
    }
    if (!shown) {
      if (cardMatchesSearchQuery(now, search)) {
        return true;
      }
      continue;
    }
    const was = before.get(cardId);
    if (!was || ordersBy(search.sort as CardListSort | undefined, was, now)) {
      return true;
    }
  }
  return false;
};

const namesCard = (queryKey: QueryKey, cardIds: readonly string[]) => {
  const cardId = argsOf(queryKey)?.params?.cardId;
  return typeof cardId === "string" && cardIds.includes(cardId);
};

/** Which reads run again after `change`, once the store holds it. */
export const staleAfter =
  (change: CardsChanged) =>
  (query: Query): boolean => {
    const [root, operation] = query.queryKey as [unknown, string];
    if (root !== APP) {
      return false;
    }
    switch (operation) {
      case "listLibraryCards":
        return libraryListStale(query, change);
      case "getCard":
        return (
          namesCard(query.queryKey, change.cardIds) &&
          change.cardIds.some((id) => change.after.get(id) === undefined)
        );
      case "listCards": {
        const items = (query.state.data as { items?: ClientCard[] } | undefined)
          ?.items;
        return change.cardIds.some((id) => {
          const now = change.after.get(id);
          const shown = items?.some((item) => item.id === id) ?? true;
          return now === undefined || Boolean(now?.isPinned) !== shown;
        });
      }
      default:
        return false;
    }
  };

/** Every cached copy of a card, from the lists, the pins and the dialog. */
export const knownCard = (
  store: AppStore,
  cardId: string
): ClientCard | undefined => {
  const listed = cachedCard(store, cardId);
  if (listed) {
    return listed;
  }
  for (const [, data] of store.getQueriesData<{ items?: ClientCard[] }>({
    queryKey: [APP, "listCards"],
  })) {
    const found = data?.items?.find((item) => item.id === cardId);
    if (found) {
      return found;
    }
  }
  for (const [, value] of store.getQueriesData<ClientCard | null>({
    queryKey: [APP, "getCard"],
  })) {
    if (value?.id === cardId) {
      return value;
    }
  }
  return undefined;
};

const pathOf = (url: unknown) =>
  typeof url === "string" ? url.split("?", 1)[0] : url;

/**
 * `card` as the server sent it, in the shape `previous` has: a list holds
 * fewer fields than one card's read (and only the start of a long note),
 * and a signed media link that still names the same file keeps its old
 * address, so the picture on screen doesn't load again.
 */
export const mergedCard = (
  previous: ClientCard,
  card: ClientCard
): ClientCard => {
  // Tile text the server worked out for older words is dropped when the
  // words change; the tile works it out again.
  const {
    contentIsExcerpt: _excerpt,
    tileText: heldTileText,
    ...kept
  } = previous;
  const row: Record<string, unknown> = {
    ...kept,
    ...(previous.contentIsExcerpt && typeof card.content !== "string"
      ? { contentIsExcerpt: true }
      : {}),
  };
  const sameWords =
    card.type === previous.type &&
    (typeof card.content !== "string" ||
      (previous.contentIsExcerpt
        ? card.content.startsWith(previous.content ?? "")
        : card.content === previous.content));
  const tileText = card.tileText ?? (sameWords ? heldTileText : undefined);
  if (tileText) {
    row.tileText = tileText;
  }
  for (const [name, value] of Object.entries(card)) {
    if (name === "tileText") {
      continue;
    }
    if (!Object.hasOwn(previous, name)) {
      continue;
    }
    const held = (previous as Record<string, unknown>)[name];
    if (name.endsWith("Url") && pathOf(held) === pathOf(value)) {
      continue;
    }
    row[name] = value;
  }
  if (
    Object.hasOwn(previous, "content") &&
    typeof card.content === "string" &&
    card.content.length > GRID_EXCERPT_LENGTH
  ) {
    const last = card.content.charCodeAt(GRID_EXCERPT_LENGTH - 1);
    const splitsPair = last >= 0xd8_00 && last <= 0xdb_ff;
    row.content = card.content.slice(
      0,
      GRID_EXCERPT_LENGTH - Number(splitsPair)
    );
    row.contentIsExcerpt = true;
  }
  return row as ClientCard;
};

/**
 * Puts the server's copy of each card everywhere it shows: the lists (where
 * a card that no longer matches leaves), the pins and an open card. `null`
 * takes a card out.
 */
export const patchCards = (
  store: AppStore,
  cards: ReadonlyMap<string, ClientCard | null>
) => {
  if (cards.size === 0) {
    return;
  }
  const ids = new Set(cards.keys());
  updateCardsInSearchQueries(store, ids, (card) => {
    const next = cards.get(card.id);
    return next ? mergedCard(card, next) : null;
  });
  for (const [queryKey, data] of store.getQueriesData<{
    items?: ClientCard[];
  }>({ queryKey: [APP, "listCards"] })) {
    if (!data?.items?.some((item) => ids.has(item.id))) {
      continue;
    }
    store.setQueryData(queryKey, {
      ...data,
      items: data.items.flatMap((item) => {
        const next = cards.get(item.id);
        if (next === undefined) {
          return [item];
        }
        return next?.isPinned ? [mergedCard(item, next)] : [];
      }),
    });
  }
  for (const [queryKey, value] of store.getQueriesData<ClientCard | null>({
    queryKey: [APP, "getCard"],
  })) {
    const next = value ? cards.get(value.id) : undefined;
    if (value && next) {
      store.setQueryData(queryKey, { ...value, ...next });
    }
  }
};

/** Snapshots of the cards a change names, as the store holds them now. */
export const knownCards = (store: AppStore, cardIds: readonly string[]) => {
  const known = new Map<string, ClientCard>();
  for (const cardId of cardIds) {
    const card = knownCard(store, cardId);
    if (card) {
      known.set(cardId, card);
    }
  }
  return known;
};

export interface CardWriteChange {
  /** The server's copy of a card, when the write answered with one. */
  readonly answer?: ClientCard | null;
  readonly cardIds: readonly string[];
  /** The write's change to one card, as its optimistic update makes it. */
  readonly edit?: (card: ClientCard, now: number) => ClientCard | null;
  /** The `Reactivity` keys of the other reads it touches (`readKeys.ts`). */
  readonly keys?: readonly string[];
}

const isCard = (value: unknown): value is ClientCard =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as { id?: unknown }).id === "string" &&
  typeof (value as { type?: unknown }).type === "string";

/** A write's answer when it is the card it changed (`updateCard`, …). */
export const answeredCard = (result: unknown): ClientCard | undefined =>
  isCard(result) ? result : undefined;

/**
 * The refresh for a write that changes cards: `describe` names them from
 * the write's input and answer. The cards are patched where they show, and
 * only the reads `staleAfter` picks run again.
 */
export const cardWrite = <Variables, Result>(
  describe: (variables: Variables, result?: Result) => CardWriteChange
): CardWriteRefresh => {
  const before = new Map<unknown, Map<string, ClientCard>>();
  return {
    kind: "cards",
    started: (store, variables) => {
      const { cardIds } = describe(variables as Variables);
      before.set(variables, knownCards(store, cardIds));
    },
    settled: Effect.fnUntraced(function* (store, { result, variables }) {
      const was = before.get(variables) ?? new Map<string, ClientCard>();
      before.delete(variables);
      const { answer, cardIds, edit, keys } = describe(
        variables as Variables,
        result as Result
      );
      // Another write still queued may have changed the same card on
      // screen already; its answer comes later, so this one isn't put in.
      const othersRunning = writeState(store, [APP, "getCard"]).running > 0;
      const after = new Map<string, ClientCard | null>();
      for (const cardId of cardIds) {
        if (answer?.id === cardId) {
          if (othersRunning) {
            continue;
          }
          after.set(cardId, answer);
          continue;
        }
        const old = was.get(cardId);
        const now =
          old && edit ? edit(old, store.now()) : knownCard(store, cardId);
        if (now !== undefined) {
          after.set(cardId, now);
        }
      }
      if (answer && !othersRunning) {
        patchCards(store, new Map([[answer.id, answer]]));
      }
      if (keys?.length) {
        yield* invalidateAfterWrite(store, keys);
      }
      return staleAfter({ after, before: was, cardIds });
    }),
  };
};

/**
 * New cards this tab is reading to put in place. The live socket's echo of
 * the write leaves them to that read instead of reading the lists again.
 */
export const readingNewCards = new Set<string>();

export interface CardCreatedChange {
  /** The new card's id, once the server made one. */
  readonly cardId?: string;
  /** Reads keyed by what a new card touches (`readKeys.ts`). */
  readonly keys?: readonly string[];
  /** It waits in the offline journal: its placeholder stays until it syncs. */
  readonly queued?: boolean;
  /** The placeholder shown for it while it saved, to swap out. */
  readonly replaces?: string;
}

/** Puts a new card where it shows; what then reads again. */
export const showNewCard = (
  store: AppStore,
  card: ClientCard,
  replaces?: string
): ((query: Query) => boolean) => {
  const shown = mergedCard(card, card);
  // A live change or a list read may have brought the card in already.
  const known = knownCard(store, card.id) !== undefined;
  let swapped = false;
  if (replaces) {
    updateCardsInSearchQueries(store, new Set([replaces]), () => {
      if (known) {
        return null;
      }
      swapped = true;
      return shown;
    });
  }
  if (!(swapped || known)) {
    addCardToSearchQueries(store, shown);
  }
  // Where it shows, it shows in place (the top of a newest-first list).
  return staleAfter({
    after: new Map([[card.id, shown]]),
    before: new Map([[card.id, shown]]),
    cardIds: [card.id],
  });
};

/**
 * The refresh for a write that makes a card. Once the write is done (so later
 * writes don't wait on it), the new card is read by itself and takes its
 * placeholder's place. Without a new card, or when that read fails, every read
 * of cards' state runs again.
 */
export const cardCreated = <Variables, Result>(
  describe: (variables: Variables, result?: Result) => CardCreatedChange
): CardWriteRefresh => ({
  kind: "cards",
  started: () => undefined,
  settled: Effect.fnUntraced(function* (store, { result, variables }) {
    const { cardId, keys, queued, replaces } = describe(
      variables as Variables,
      result as Result
    );
    if (queued) {
      return () => false;
    }
    if (keys?.length) {
      yield* invalidateAfterWrite(store, keys);
    }
    const dropPlaceholder = () => {
      if (replaces) {
        updateCardsInSearchQueries(store, new Set([replaces]), () => null);
      }
    };
    const everyCardRead = ({ queryKey }: Query) => readsCardState(queryKey);
    if (!cardId) {
      dropPlaceholder();
      return everyCardRead;
    }
    readingNewCards.add(cardId);
    // On its own: later writes don't wait for the new card to be read.
    yield* readNewCard(cardId).pipe(
      Effect.ensuring(Effect.sync(() => readingNewCards.delete(cardId))),
      Effect.flatMap((card) => {
        if (card) {
          // Lists read again from it, also where its changes can't be read.
          localLibraryChanged(new Map([[card.id, card]]));
          return refreshLiveQueries(store, showNewCard(store, card, replaces));
        }
        // The lists may not have it either, as the connection has gone.
        const placeholder = replaces && cachedCard(store, replaces);
        if (placeholder) {
          addWaitingNote(placeholder, cardId);
        }
        dropPlaceholder();
        return refreshLiveQueries(store, everyCardRead);
      }),
      Effect.forkDetach({ startImmediately: true })
    );
    return () => false;
  }),
});
