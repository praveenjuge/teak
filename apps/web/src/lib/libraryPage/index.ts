import { formatSearchQualifier, parseSearchQuery } from "@teak/shared";
import { captureEvent } from "@teak/shared/telemetry/analytics";
import { captureClientException } from "@teak/shared/telemetry/clientTelemetry";
import type { CardType } from "@teak/shared/constants";
import { Effect, Stream } from "effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { isOptimisticCard } from "@/components/cards/types";
import { warmCard } from "@/components/cards/warmCard";
import { emptyOf } from "@/components/library/emptyState";
import {
  type AppStore,
  dataOf,
  errorOf,
  hasPageAfter,
  type InfiniteData,
  type QueryKey,
  skipToken,
} from "@/lib/appStore/store";
import { pagesAtom, queryAtom } from "@/lib/appStore/ui";
import type { CardView } from "@/lib/cardActions";
import { getAdjacentCardIdsKeepingPlace } from "@/lib/cardNeighbors";
import { makeCardRunner } from "@/lib/cardRunner";
import {
  makeSearch,
  readSearch,
  type SearchPage,
  type SearchUrlWriteOptions,
} from "@/lib/cardsSearch";
import {
  type CardsSearchQueryArgs,
  semanticSearchText,
} from "@/lib/cardsSearchState";
import type { ClientCard } from "@/lib/cardTypes";
import {
  buildSmartFolderQuery,
  type FolderSummary,
  manualFolders,
} from "@/lib/folders";
import { gridView, reportFirstGridPage } from "@/lib/gridTiming";
import { translationsAtom } from "@/lib/i18n";
import { idle } from "@/lib/idle";
import type { LibraryArgs } from "@/lib/librarySearch";
import type { LibraryView } from "@/lib/libraryViews";
import { searchNoteText } from "@/lib/noResults";
import { gridCardsQueryArgs, showsPinnedStrip } from "@/lib/pinnedCards";
import {
  cardQueries,
  type HiddenCardsView,
  keepSamePage,
  libraryCards,
} from "@/lib/queries/cards";
import { folderQueries } from "@/lib/queries/folders";
import { fire } from "@/lib/scoped";
import { reportSearch } from "@/lib/searchAnalytics";
import { meaningAtom, rankingAtom } from "@/lib/searchRequests";
import type { LibrarySort, SearchUrlState } from "@/lib/searchUrlState";
import { steadyAtom } from "@/lib/steadyAtom";
import {
  type PendingUpload,
  pendingUploadsAtom,
  uploadShowsMore,
  withLocalPreview,
} from "@/lib/upload/pendingUploads";
import { makeHeader } from "./header";
import { narrowsBeyondWords, searchChips, searchResults } from "./results";
import { makeVaultSetup } from "./vaultSetup";

/** What the URL says a library page shows. */
export interface LibraryInput {
  readonly addToFolderId?: string;
  readonly folderId?: string;
  readonly selectedCardId: string | null;
  readonly url: SearchUrlState;
  readonly view: LibraryView;
}

/** How a library page moves the URL, as the page is now. */
export type LibraryDoors = Pick<
  SearchPage,
  "navigateView" | "readUrl" | "writeUrl"
> & { readonly switchCard: (cardId: string) => void };

type Pages = Parameters<typeof libraryCards>[0];

/** How long a card is open before its neighbours load, so rushing past doesn't load them all. */
const NEIGHBOURS_AFTER_MS = 250;

// One empty list, so nothing that follows the cards changes while they load.
const NO_CARDS: readonly ClientCard[] = [];

const foldersAtom = queryAtom(folderQueries.list());
const pinnedAtom = queryAtom(cardQueries.pinned());
const folderOf = Atom.family((folderId: string) =>
  queryAtom(folderQueries.folder({ folderId }))
);
/**
 * A folder by its id. Until its own read answers, the folder list says what it
 * is, so its page asks for its cards at once, and opens without a connection.
 * Undefined while neither knows it, null when it's gone.
 */
const knownFolder = (
  get: Atom.AtomContext,
  folderId: string
): FolderSummary | null | undefined => {
  const folder = dataOf(get(folderOf(folderId)));
  return folder === undefined
    ? dataOf(get(foldersAtom))?.find(({ id }) => id === folderId)
    : folder;
};
const anchorOf = Atom.family((cardId: string) =>
  queryAtom(cardQueries.similarAnchor({ cardId }))
);
const hiddenOf = Atom.family((place: HiddenCardsView) =>
  queryAtom(cardQueries.viewHasHiddenCards(place))
);

const listOptions = (args: LibraryArgs | null) =>
  cardQueries.search(args ?? skipToken);
const listOf = Atom.family((args: LibraryArgs) => pagesAtom(listOptions(args)));

/** The first read that failed with nothing to show. */
const failureOf = (result: AsyncResult.AsyncResult<unknown, unknown>) =>
  AsyncResult.isFailure(result) &&
  !result.waiting &&
  dataOf(result) === undefined
    ? { error: errorOf(result) }
    : null;

/**
 * One page of the library, apart from what draws it: its search, the cards
 * it finds, and what shows where there are none. `view` holds what shows;
 * `run` does what follows from it for as long as the page is open.
 */
export const makeLibraryPage = (
  store: AppStore,
  first: LibraryInput,
  doors: () => LibraryDoors
) => {
  const { registry } = store;
  const inputAtom = Atom.make(first).pipe(Atom.keepAlive);
  const showRelatedAtom = Atom.make(true).pipe(Atom.keepAlive);
  const input = () => registry.get(inputAtom);

  const folderAtom = Atom.make((get): FolderSummary | null | undefined => {
    const { folderId } = get(inputAtom);
    return folderId ? knownFolder(get, folderId) : undefined;
  });
  const addToFolderAtom = Atom.make((get) => {
    const { addToFolderId } = get(inputAtom);
    const folder = addToFolderId && knownFolder(get, addToFolderId);
    return folder ? { id: folder.id, name: folder.name } : null;
  });
  const smartQueryAtom = Atom.make((get) => {
    const folder = get(folderAtom);
    return folder?.kind === "smart" ? (folder.query ?? "") : undefined;
  });
  const pageAtom = Atom.make((get) => ({
    folderId: get(folderAtom)?.id,
    folderQuery: get(smartQueryAtom),
    view: get(inputAtom).view,
    weekStart: 0 as const,
  }));
  /** A folder's own page waits to know the folder before it asks for cards. */
  const readyAtom = Atom.make(
    (get) => !get(inputAtom).folderId || Boolean(get(folderAtom))
  );

  const search = makeSearch(
    registry,
    () => ({ ...registry.get(pageAtom), ...doors() }),
    first.url
  );
  const searchAtom = Atom.make((get) =>
    readSearch(
      get(inputAtom).url,
      get(search.draftAtom),
      get(pageAtom),
      search.fallbackSeed
    )
  );
  // Typing that asks for nothing new changes nothing below this.
  const argsAtom = steadyAtom((get) => get(searchAtom).queryArgs);

  const meaningNowAtom = Atom.make((get) => {
    const { folderId, folderQuery, searchQuery = "" } = get(argsAtom);
    return meaningAtom(
      get(readyAtom) && semanticSearchText(searchQuery, folderQuery)
        ? { folderId, folderQuery, searchQuery }
        : null
    );
  });
  const semanticAtom = Atom.make((get) => get(get(meaningNowAtom)));

  const stripAtom = Atom.make((get) => {
    const { addToFolderId, folderId, view } = get(inputAtom);
    return showsPinnedStrip({
      isAddingToFolder: Boolean(addToFolderId),
      isFolderView: Boolean(folderId),
      queryArgs: get(argsAtom),
      view,
    });
  });
  const pinnedCardsAtom = Atom.make((get) => {
    // Read even when hidden: an undone pin goes back among these.
    const pinned = dataOf(get(pinnedAtom));
    return (get(stripAtom) && pinned) || NO_CARDS;
  });

  /** The list to read, or null while it waits for a folder or its scores. */
  const listArgsAtom = steadyAtom((get): LibraryArgs | null => {
    const args = get(argsAtom);
    const ready = get(readyAtom);
    const ranks =
      ready &&
      args.sort === "relevance" &&
      semanticSearchText(args.searchQuery ?? "", args.folderQuery) !== "";
    const { holding, useRelevanceScores } = get(
      rankingAtom(ranks ? args : null)
    );
    if (!ready || holding) {
      return null;
    }
    return {
      ...gridCardsQueryArgs(args, get(stripAtom)),
      ...(useRelevanceScores ? { useRelevanceScores: true } : {}),
    };
  });

  let last: { data: Pages; queryKey: QueryKey } | undefined;
  /** The loaded cards, or the last answer while another search loads. */
  const listAtom = Atom.make((get) => {
    const args = get(listArgsAtom);
    const options = listOptions(args);
    const pages = args && get(listOf(args));
    const data = pages && (dataOf(pages.result) as Pages | undefined);
    if (data) {
      last = { data, queryKey: options.queryKey };
    }
    const failure = (pages && failureOf(pages.result)) || null;
    // The cards are here, but the page after them couldn't be read.
    const stuck =
      data && pages && AsyncResult.isFailure(pages.result)
        ? { error: errorOf(pages.result) }
        : null;
    const shown =
      data ??
      (failure
        ? undefined
        : (keepSamePage(options.queryKey)(last?.data, last) as
            Pages | undefined));
    return {
      answered: Boolean(data),
      cards: shown ? libraryCards(shown) : NO_CARDS,
      didYouMean: data?.pages[0]?.didYouMean ?? null,
      failure,
      hasMore: Boolean(
        data && hasPageAfter(options as never, data as InfiniteData<unknown>)
      ),
      loadingMore: pages?.fetchingNextPage ?? false,
      queryKey: options.queryKey,
      stuck: pages?.result.waiting ? null : stuck,
    };
  });
  const failureAtom = Atom.make((get) => {
    const { folderId } = get(inputAtom);
    const { failure, hasMore, stuck } = get(listAtom);
    return (
      failure ??
      // Cards may be left to find, so it doesn't say there are none.
      (hasMore && get(displayAtom).length === 0 ? stuck : null) ??
      (folderId && get(folderAtom) === undefined
        ? failureOf(get(folderOf(folderId)))
        : null)
    );
  });

  const resultsAtom = Atom.make((get) => {
    const { answered, cards } = get(listAtom);
    return searchResults(get(searchAtom), get(smartQueryAtom), cards, answered);
  });
  const displayAtom = Atom.make((get) => {
    const { cards, related } = get(resultsAtom);
    return get(showRelatedAtom) || related.size === 0
      ? cards
      : cards.filter(({ id }) => !related.has(id));
  });

  /** Everything still on its way that could bring this search a card. */
  const pendingAtom = Atom.make((get) => {
    const list = get(listAtom);
    return {
      cards: !list.answered,
      firstMatch: get(displayAtom).length === 0 && list.hasMore,
      meaning: get(semanticAtom).isPending,
      typing: get(searchAtom).isSearchPending,
    };
  });

  const similarityAtom = Atom.make((get) => {
    const { similarity } = parseSearchQuery(get(argsAtom).searchQuery ?? "");
    if (!similarity) {
      return null;
    }
    const like = similarity.kind === "like";
    const anchor = like ? dataOf(get(anchorOf(similarity.cardId))) : undefined;
    let title: string | undefined;
    if (like) {
      title =
        anchor?.status === "unavailable"
          ? "unavailable card"
          : (anchor?.title ?? "…");
    }
    return { anchorPending: anchor?.status === "pending", like, title };
  });

  const hiddenAtom = Atom.make((get) => {
    const { folderId, view } = get(inputAtom);
    const { hasNoSearchFilters, searchState } = get(searchAtom);
    const folder = get(folderAtom);
    const asks =
      get(displayAtom).length === 0 &&
      hasNoSearchFilters &&
      get(listAtom).answered &&
      !(folderId && (folder === undefined || folder?.kind === "smart"));
    if (!asks) {
      return false;
    }
    const place: HiddenCardsView = folder
      ? { folderId: folder.id }
      : {
          view:
            view === "all" && searchState.showArchivedOnly ? "archive" : view,
        };
    return dataOf(get(hiddenOf(place))) === true;
  });

  const folderNamesAtom = Atom.make((get) => {
    const folders = dataOf(get(foldersAtom));
    return (
      folders &&
      new Set(manualFolders(folders).map(({ name }) => name.toLowerCase()))
    );
  });

  const chipsAtom = Atom.make((get) =>
    searchChips(get(searchAtom), get(translationsAtom))
  );
  const suggestionAtom = Atom.make((get) => {
    const pending = get(pendingAtom);
    return pending.cards ||
      pending.typing ||
      pending.meaning ||
      get(searchAtom).searchTerms === ""
      ? null
      : get(listAtom).didYouMean;
  });
  const noResultsAtom = Atom.make((get) => {
    const { folderId, view } = get(inputAtom);
    const shown = get(searchAtom);
    const { searchTerms, searchState } = shown;
    const pending = get(pendingAtom);
    const foundNothing =
      get(displayAtom).length === 0 &&
      !shown.hasNoSearchFilters &&
      !get(listAtom).hasMore &&
      !(pending.cards || pending.typing || pending.meaning);
    const hasFilters = narrowsBeyondWords(shown);
    const savesNotes = !(
      folderId ||
      view === "favorites" ||
      searchState.showTrashOnly ||
      searchState.showArchivedOnly
    );
    const query = get(argsAtom).searchQuery ?? "";
    return {
      canSearchEverything: Boolean(folderId) || view !== "all",
      chips: get(chipsAtom).map(({ key, label }) => ({ key, label })),
      hasFilters,
      noteText:
        foundNothing && savesNotes
          ? searchNoteText(searchTerms, hasFilters)
          : null,
      query: searchTerms,
      suggestion: foundNothing ? get(suggestionAtom) : null,
      todo: Boolean(
        parseSearchQuery(query).todo ||
        parseSearchQuery(get(smartQueryAtom) ?? "").todo
      ),
    };
  });

  const vaultAtom = makeVaultSetup();
  /** The library's own view: the composer, and files on their way up. */
  const showsNewCardsAtom = Atom.make((get) => {
    const { folderId, view } = get(inputAtom);
    const { hasNoSearchFilters, searchState } = get(searchAtom);
    return (
      hasNoSearchFilters &&
      !(
        folderId ||
        view === "favorites" ||
        searchState.showTrashOnly ||
        searchState.showArchivedOnly
      )
    );
  });
  const gridCardsAtom = Atom.make((get) => {
    const cards = get(displayAtom);
    const uploads = get(showsNewCardsAtom) ? get(pendingUploadsAtom) : [];
    if (uploads.length === 0) {
      return cards;
    }
    // A made card replaces its placeholder as soon as it has all that shows.
    const shown = new Map(cards.map((card) => [card.id as string, card]));
    const held = new Set<string>();
    const landed = new Map<string, PendingUpload>();
    const waiting = uploads.filter((upload) => {
      const made = upload.cardId ? shown.get(upload.cardId) : undefined;
      if (made && uploadShowsMore(upload, made)) {
        held.add(made.id);
        return true;
      }
      if (made) {
        landed.set(made.id, upload);
      }
      return !made;
    });
    return [
      ...waiting.map(({ card }) => card),
      ...cards
        .filter(({ id }) => !held.has(id))
        .map((card) => {
          const upload = landed.get(card.id);
          return upload ? withLocalPreview(card, upload) : card;
        }),
    ];
  });

  const gridAtom = Atom.make((get) => {
    const { resetKey, searchState } = get(searchAtom);
    const { hasMore, loadingMore } = get(listAtom);
    const { folderId } = get(inputAtom);
    const folder = get(folderAtom);
    let view: CardView = "library";
    if (searchState.showTrashOnly) {
      view = "trash";
    } else if (searchState.showArchivedOnly) {
      view = "archive";
    }
    return {
      addToFolder: get(addToFolderAtom),
      cards: get(gridCardsAtom),
      folder:
        folder && folder.kind !== "smart"
          ? { id: folder.id, name: folder.name }
          : null,
      hasMore,
      loadingMore,
      resetKey: `${folderId ?? ""}::${resetKey}`,
      view,
    };
  });

  const settingUpAtom = Atom.make((get) => {
    const { folderId, view } = get(inputAtom);
    return (
      get(vaultAtom) === "settingUp" &&
      get(searchAtom).hasNoFilters &&
      !folderId &&
      view === "all"
    );
  });

  const emptyAtom = Atom.make((get) => {
    const { folderId, view } = get(inputAtom);
    const { hasNoFilters, hasNoSearchFilters, searchState } = get(searchAtom);
    const folder = get(folderAtom);
    const pending = get(pendingAtom);
    const similar = get(similarityAtom);
    return emptyOf({
      failed: get(failureAtom) !== null,
      folder,
      hasNoFilters,
      hasNoSearchFilters,
      hidden: get(hiddenAtom),
      inFolder: Boolean(folderId),
      loading:
        (Boolean(folderId) && folder === undefined) ||
        pending.cards ||
        pending.firstMatch ||
        pending.typing ||
        pending.meaning,
      results: get(noResultsAtom),
      showsArchive: searchState.showArchivedOnly,
      similar: similar && {
        like: similar.like,
        outcome: similar.anchorPending ? "pending" : get(semanticAtom).outcome,
      },
      vaultLoading: get(vaultAtom) === "loading",
      view,
    });
  });

  /** What `LibraryBody` draws. */
  const bodyAtom = Atom.make((get) => {
    const { folderId, view } = get(inputAtom);
    const { hasNoSearchFilters } = get(searchAtom);
    const query = get(smartQueryAtom);
    return {
      empty: get(emptyAtom),
      grid: get(gridAtom),
      pinned: get(pinnedCardsAtom),
      related:
        (query !== undefined || !hasNoSearchFilters) &&
        get(resultsAtom).related.size > 0 &&
        get(listAtom).answered
          ? get(showRelatedAtom)
          : null,
      settingUp: get(settingUpAtom),
      showsComposer: get(showsNewCardsAtom),
      smartQuery:
        query === undefined
          ? null
          : { folderNames: get(folderNamesAtom), query },
      suggestion: get(displayAtom).length > 0 ? get(suggestionAtom) : null,
      trash: view === "trash" && !folderId,
    };
  });

  let place: readonly string[] | undefined;
  /** The open card's neighbours, in the order the page shows them. */
  const stepsAtom = Atom.make((get) => {
    const { selectedCardId } = get(inputAtom);
    const ids = [...get(pinnedCardsAtom), ...get(displayAtom)]
      .map(({ id }) => id as string)
      .filter((id) => !isOptimisticCard(id));
    if (selectedCardId && ids.includes(selectedCardId)) {
      place = ids;
    }
    const from = (cardId: string | null) =>
      getAdjacentCardIdsKeepingPlace(ids, place, cardId);
    const { next, previous } = from(selectedCardId);
    return { from, next: Boolean(next), previous: Boolean(previous) };
  });

  /** The ids on either side of the open card, the next one first. */
  const neighboursAtom = steadyAtom((get): readonly string[] => {
    const { from } = get(stepsAtom);
    const { next, previous } = from(get(inputAtom).selectedCardId);
    return [next, previous].filter((id) => id !== undefined);
  });
  /** Gets the cards the arrow keys reach ready while one is open. */
  const warmNeighbours = (ids: readonly string[]) =>
    Effect.sleep(NEIGHBOURS_AFTER_MS).pipe(
      Effect.andThen(idle()),
      Effect.andThen(() => {
        const shown = [
          ...registry.get(pinnedCardsAtom),
          ...registry.get(displayAtom),
        ];
        return Effect.forEach(
          ids.flatMap((id) => shown.find((card) => card.id === id) ?? []),
          (card) => warmCard(store, card, true),
          { concurrency: "unbounded", discard: true }
        );
      })
    );

  /** Where Revisit can start, if this page has it. */
  const revisitAtom = Atom.make((get): "empty" | "ready" | undefined => {
    const { showArchivedOnly, showTrashOnly } = get(searchAtom).searchState;
    if (showArchivedOnly || showTrashOnly) {
      return;
    }
    return get(displayAtom).length === 0 && get(listAtom).answered
      ? "empty"
      : "ready";
  });
  const saveableAtom = Atom.make((get) => {
    const { searchState, searchTerms } = get(searchAtom);
    return buildSmartFolderQuery({
      folder: get(folderAtom),
      tag: searchState.tagFilter,
      terms: searchTerms,
      types: searchState.filterTags,
      view: get(inputAtom).view,
    });
  });
  const headerPageAtom = Atom.make((get) => {
    const { folderId, view } = get(inputAtom);
    return {
      folder: get(folderAtom),
      folderNames: get(folderNamesAtom),
      inFolder: Boolean(folderId),
      revisit: get(revisitAtom),
      saves: get(saveableAtom) !== null,
      search: get(searchAtom),
      similarTitle: get(similarityAtom)?.title,
      smartQuery: get(smartQueryAtom),
      trash: view === "trash" && !folderId,
      view,
    };
  });

  const viewAtom = Atom.make((get) => {
    const shown = get(searchAtom);
    const { searchState } = shown;
    const { folderId, selectedCardId } = get(inputAtom);
    const folder = get(folderAtom);
    const cards = get(displayAtom);
    return {
      addToFolder: get(addToFolderAtom),
      body: get(bodyAtom),
      cards,
      folder,
      /** Styles, colors and dates, which a smart folder can't keep. */
      hasUnsavableFilters:
        searchState.styleFilters.length > 0 ||
        searchState.hueFilters.length > 0 ||
        searchState.hexFilters.length > 0 ||
        searchState.timeFilter !== null,
      revisit: {
        open: shown.librarySort === "revisit" && get(revisitAtom) !== undefined,
        queryArgs: folderId && !folder ? null : get(argsAtom),
      },
      header: get(headerAtom),
      saveableQuery: get(saveableAtom),
      search: shown,
      selectedCard: cards.find(({ id }) => id === selectedCardId) ?? null,
      steps: get(stepsAtom),
    };
  });

  // Moving through cards, and what a step already asked for.
  let steppingTo: string | null = null;
  const step = (direction: 1 | -1) => {
    const { from } = registry.get(stepsAtom);
    const { next, previous } = from(steppingTo ?? input().selectedCardId);
    const target = direction > 0 ? next : previous;
    if (target) {
      steppingTo = target;
      doors().switchCard(target);
    }
  };

  // Where Revisit was picked from, to go back to, unless a card was opened.
  let pickedFrom: LibrarySort | null = null;
  let openedCard = false;
  const runner = makeCardRunner(store, () => registry.get(translationsAtom));
  const setSort = (next: LibrarySort, options?: SearchUrlWriteOptions) =>
    search.setSort(next, options);
  const succeeded = Effect.map(
    ({ failedIds }: { failedIds: readonly string[] }) => failedIds.length === 0
  );
  const revisit = {
    archive: (cardId: string) => succeeded(runner.runBulk("archive", [cardId])),
    exit: () => {
      const previous = pickedFrom;
      pickedFrom = null;
      if (previous !== null && !openedCard) {
        window.history.back();
        return;
      }
      setSort(previous ?? "newest", { replace: true });
    },
    unarchive: (cardId: string) =>
      succeeded(runner.runBulk("unarchive", [cardId], { silent: true })),
  };
  const sort = (next: LibrarySort) => {
    const { librarySort } = registry.get(searchAtom);
    if (next === "revisit" && librarySort !== "revisit") {
      pickedFrom = librarySort;
    }
    setSort(next);
  };

  const { headerAtom, onHeader } = makeHeader(
    registry,
    headerPageAtom,
    search,
    sort
  );

  const follow = <A>(
    atom: Atom.Atom<A>,
    act: (now: A) => Effect.Effect<unknown>
  ) =>
    Atom.toStream(atom).pipe(
      Stream.switchMap((now) => Stream.fromEffectDrain(act(now))),
      Stream.runDrain,
      Effect.forkScoped
    );

  let countAtLoadMore: number | null = null;
  const moreAtom = Atom.make((get) => {
    const { hasMore, loadingMore, queryKey, stuck } = get(listAtom);
    return {
      canLoad: hasMore && !loadingMore,
      count: get(displayAtom).length,
      queryKey,
      stuck: stuck !== null,
    };
  });
  /** Reads the next page, now or as soon as the one on its way is here. */
  const loadMore = () => {
    const { canLoad, count, queryKey } = registry.get(moreAtom);
    countAtLoadMore = count;
    if (canLoad) {
      fire(store.fetchNextPage(store.entry(queryKey)));
    }
  };
  /**
   * Keeps reading pages while none of the loaded cards shows, and again when
   * a page someone asked for added nothing shown: what's hidden (related
   * cards with "Hide related", a smart folder's filter) must not stall the
   * grid. After a page that couldn't be read it waits to be asked again.
   */
  const seek = follow(moreAtom, ({ canLoad, count, stuck }) =>
    Effect.sync(() => {
      if (!canLoad || stuck) {
        return;
      }
      if (count === 0 || countAtLoadMore === count) {
        loadMore();
      } else {
        countAtLoadMore = null;
      }
    })
  );

  let reported: CardsSearchQueryArgs | null = null;
  const searchedAtom = Atom.make((get) => {
    const { cards } = get(listAtom);
    const pending = get(pendingAtom);
    return get(searchAtom).hasActiveSearch &&
      !(
        pending.cards ||
        pending.firstMatch ||
        (cards.length === 0 && pending.meaning)
      )
      ? { args: get(argsAtom), count: cards.length }
      : null;
  });
  const report = follow(searchedAtom, (searched) =>
    Effect.sync(() => {
      if (searched && searched.args !== reported) {
        reported = searched.args;
        reportSearch(searched.args.searchQuery ?? "", searched.count);
      }
    })
  );

  const firstPageAtom = Atom.make((get) => {
    const { answered, cards } = get(listAtom);
    const { folderId, url, view } = get(inputAtom);
    return answered
      ? {
          cardCount: cards.length,
          view: gridView({
            inFolder: Boolean(folderId),
            searching: Boolean(url.q),
            view,
          }),
        }
      : null;
  });
  const tidyAtom = Atom.make((get) => ({
    folderQuery: get(smartQueryAtom),
    url: get(inputAtom).url,
  }));

  return {
    /** Removes one part of a search that found nothing. */
    removeChip: (key: string) =>
      registry
        .get(chipsAtom)
        .find((chip) => chip.key === key)
        ?.remove(search),
    loadMore,
    onHeader,
    /** Shows only this type of card. */
    pickType: (type: string) => search.addFilter(type as CardType),
    pickTag: (tag: string) =>
      search.addQualifier(
        formatSearchQualifier({ key: "tag", value: tag.trim() })
      ),
    /** Asks again for a search by meaning that got no answer. */
    retryMeaning: () => registry.refresh(registry.get(meaningNowAtom)),
    /** Reads again what couldn't be read. */
    retry: () => {
      const { folderId } = input();
      const keys = [
        registry.get(listAtom).queryKey,
        ...(folderId ? [folderQueries.folder({ folderId }).queryKey] : []),
      ];
      fire(
        Effect.forEach(
          keys,
          (queryKey) => store.invalidateQueries({ queryKey }),
          { concurrency: "unbounded", discard: true }
        )
      );
    },
    revisit,
    /** What follows from the page while it's open. */
    run: Effect.gen(function* () {
      yield* Effect.addFinalizer(() => Effect.sync(search.stop));
      yield* seek;
      yield* report;
      yield* follow(neighboursAtom, (ids) =>
        ids.length > 0 ? warmNeighbours(ids) : Effect.void
      );
      yield* follow(tidyAtom, ({ folderQuery, url }) =>
        Effect.sync(() => search.tidy(url, folderQuery))
      );
      yield* follow(firstPageAtom, (page) =>
        page ? reportFirstGridPage(page) : Effect.void
      );
      yield* follow(failureAtom, (failure) =>
        Effect.sync(() => {
          if (failure) {
            captureClientException(failure.error, { "ui.boundary": "cards" });
          }
        })
      );
    }),
    search,
    showsLike: (cardId: string) => {
      search.show({ q: `like:${cardId}`, tag: "", types: [] });
      captureEvent("similar_search_opened", { source: "panel" });
    },
    step,
    toggleRelated: () =>
      registry.set(showRelatedAtom, !registry.get(showRelatedAtom)),
    /** The URL moved. */
    update: (next: LibraryInput) => {
      if (next.selectedCardId === null || next.selectedCardId === steppingTo) {
        steppingTo = null;
      }
      const { librarySort: before } = registry.get(searchAtom);
      registry.set(inputAtom, next);
      search.follow(next.url);
      if (registry.get(searchAtom).librarySort !== "revisit") {
        // Only as the deck closes: a URL from just before it opened can still
        // arrive once it's been picked.
        if (before === "revisit") {
          pickedFrom = null;
          openedCard = false;
        }
      } else if (next.selectedCardId !== null) {
        openedCard = true;
      }
    },
    viewAtom,
  };
};

export type LibraryPage = ReturnType<typeof makeLibraryPage>;
