import type { Id } from "@teak/api/appApi/model";
import {
  type CardListSort,
  resolveQuickSearchCommand,
  type TimeFilter,
} from "@teak/shared";
import type {
  CardType,
  ColorHueBucket,
  VisualStyle,
} from "@teak/shared/constants";
import { Effect, type Fiber } from "effect";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import {
  addChips,
  applyBackspaceToCardsSearchState,
  applyEnterToCardsSearchState,
  buildCardsSearchQueryArgs,
  buildCardsSearchResetKey,
  buildCardsSearchTerms,
  type CardsOrder,
  type CardsSearchQueryArgs,
  type CardsSearchState,
  cardsSearchStateFromQuery,
  createInitialCardsSearchState,
  effectiveCardsOrder,
  getHasActiveSearch,
  getHasNoFilters,
  isSameSearch,
  nextShuffleSeed,
  orderQueryArgs,
  qualifierChipsFromText,
  REMOTE_SEARCH_DEBOUNCE_MS,
  semanticSearchText,
  visualFiltersFromUrl,
  withTypeQualifiersAsFilters,
} from "./cardsSearchState";
import {
  type LibraryView,
  libraryViewFlags,
  quickCommandTarget,
} from "./libraryViews";
import { listen } from "./scoped";
import {
  comparableSearch,
  EMPTY_SEARCH_URL_STATE,
  isSeededSort,
  type LibrarySort,
  queryOrder,
  type SearchUrlState,
  sameMembers,
} from "./searchUrlState";

/**
 * A library page's search, apart from what draws it: the box's words and
 * chips in an Atom, everything else in the URL, and the changes that keep
 * the two together.
 */

export type SearchUrlUpdate = (current: SearchUrlState) => SearchUrlState;

export interface SearchUrlWriteOptions {
  /**
   * Replace the URL's entry even for a new sort, type, tag or filter, which
   * otherwise is a step Back returns from.
   */
  replace?: boolean;
}

/** The page a search belongs to, and its URL. */
export interface SearchPage {
  readonly folderId?: Id<"folders">;
  readonly folderQuery?: string;
  readonly navigateView?: (view: LibraryView) => void;
  readonly readUrl: () => SearchUrlState;
  readonly view?: LibraryView;
  readonly weekStart: 0 | 1;
  readonly writeUrl: (
    update: SearchUrlUpdate,
    options?: SearchUrlWriteOptions
  ) => void;
}

/**
 * The search box's own state: its chips and typed words. Everything else
 * (types, tag, colors, dates, sort) is read from the URL. `q` is the URL
 * search these chips stand for; a URL that moves to another one, by Back,
 * Forward or a link, shows that one instead.
 */
export interface SearchDraft {
  keywordTags: string[];
  q: string;
  qualifierChips: string[];
  searchQuery: string;
}

const comparableQ = (q: string): string =>
  comparableSearch({ ...EMPTY_SEARCH_URL_STATE, q }).q;

// A URL's search reads into the chips pressing Enter on it would make.
const draftFromUrl = (q: string): SearchDraft => ({
  ...cardsSearchStateFromQuery(q),
  q,
});

const withSearchWords = (state: SearchUrlState, q: string): SearchUrlState => ({
  ...state,
  ...comparableSearch({ ...state, q }),
});

const searchStateOf = (
  url: SearchUrlState,
  draft: SearchDraft,
  options: { view?: LibraryView; weekStart: 0 | 1 }
): CardsSearchState => ({
  ...createInitialCardsSearchState(),
  ...(options.view === undefined ? {} : libraryViewFlags(options.view)),
  keywordTags: draft.keywordTags,
  qualifierChips: draft.qualifierChips,
  searchQuery: draft.searchQuery,
  ...visualFiltersFromUrl(url, { weekStart: options.weekStart }),
  filterTags: comparableSearch(url).types,
  tagFilter: url.tag ?? "",
});

const pillsQuery = (draft: SearchDraft, typed: string): string =>
  buildCardsSearchTerms({
    ...createInitialCardsSearchState(),
    keywordTags: draft.keywordTags,
    qualifierChips: draft.qualifierChips,
    searchQuery: typed,
  });

// Words count whether they are still typed or already chips, so Enter never
// takes a search out of Best match.
const ranksWords = (url: SearchUrlState, folderQuery: string | undefined) =>
  semanticSearchText(comparableSearch(url).q, folderQuery) !== "";

const without = <T>(items: readonly T[], item: T): T[] =>
  items.filter((other) => other !== item);

const withUrlFilters = (
  current: SearchUrlState,
  next: CardsSearchState,
  words: Pick<SearchUrlState, "q" | "types">
): SearchUrlState => {
  const {
    hexes: _hexes,
    hues: _hues,
    styles: _styles,
    date: _date,
    ...rest
  } = current;
  return {
    ...rest,
    q: words.q,
    tag: next.tagFilter,
    types: words.types,
    ...(next.styleFilters.length > 0 ? { styles: next.styleFilters } : {}),
    ...(next.hueFilters.length > 0 ? { hues: next.hueFilters } : {}),
    ...(next.hexFilters.length > 0 ? { hexes: next.hexFilters } : {}),
    ...(next.timeFilter ? { date: next.timeFilter.label } : {}),
  };
};

/** What a page shows for its URL and its box. */
export const readSearch = (
  url: SearchUrlState,
  draft: SearchDraft,
  page: Pick<SearchPage, "folderId" | "folderQuery" | "view" | "weekStart">,
  fallbackSeed: number
) => {
  const { folderId, folderQuery } = page;
  const words = comparableSearch(url).q;
  const searchState = searchStateOf(url, draft, page);
  const canSortByRelevance = ranksWords(url, folderQuery);
  const order: CardsOrder = isSeededSort(url.sort)
    ? { seed: url.seed ?? fallbackSeed, sort: url.sort }
    : { sort: url.sort };
  const effectiveOrder = effectiveCardsOrder(
    order,
    canSortByRelevance,
    url.sortPicked === true
  );
  const { shuffleSeed, sort }: { shuffleSeed?: number; sort: CardListSort } =
    queryOrder(effectiveOrder);
  const searchTerms = buildCardsSearchTerms(searchState);
  const queryArgs: CardsSearchQueryArgs = {
    ...buildCardsSearchQueryArgs({
      ...searchState,
      keywordTags: [],
      qualifierChips: [],
      searchQuery: words,
    }),
    ...orderQueryArgs(effectiveOrder),
    ...(folderId ? { folderId } : {}),
    ...(folderId && folderQuery !== undefined ? { folderQuery } : {}),
  };
  return {
    canSortByRelevance,
    hasActiveSearch: getHasActiveSearch(searchState),
    hasNoFilters: getHasNoFilters(searchState),
    hasNoSearchFilters: getHasNoFilters({
      ...searchState,
      showArchivedOnly: false,
      showFavoritesOnly: false,
      showTrashOnly: false,
    }),
    isSearchPending: !isSameSearch(comparableQ(searchTerms), words),
    librarySort: effectiveOrder.sort,
    queryArgs,
    resetKey: `${buildCardsSearchResetKey(searchState)}::${sort}${
      shuffleSeed === undefined ? "" : `:${shuffleSeed}`
    }`,
    searchState,
    searchTerms,
    shuffleSeed,
    sort,
  };
};

/**
 * One page's search box. `page` answers for the page as it is now, so every
 * change here stays the same function for the page's life.
 */
export const makeSearch = (
  registry: AtomRegistry.AtomRegistry,
  page: () => SearchPage,
  url: SearchUrlState
) => {
  const fallbackSeed = nextShuffleSeed();
  const draftAtom = Atom.make<SearchDraft>(
    draftFromUrl(comparableSearch(url).q)
  ).pipe(Atom.keepAlive);
  const draft = () => registry.get(draftAtom);
  let typing: Fiber.Fiber<void> | undefined;
  const stopWaiting = () => {
    typing?.interruptUnsafe();
    typing = undefined;
  };

  /** Puts the typed words in the URL, which is what the results read. */
  const search = () => {
    stopWaiting();
    const { readUrl, writeUrl } = page();
    const now = draft();
    const current = readUrl();
    const query = pillsQuery(
      now,
      now.searchQuery.trim() === "" ? "" : now.searchQuery
    );
    const words = withSearchWords(current, query);
    if (
      isSameSearch(words.q, now.q) &&
      sameMembers(words.types, current.types)
    ) {
      return;
    }
    registry.set(draftAtom, { ...now, q: words.q });
    writeUrl((latest) => withSearchWords(latest, query));
  };

  const type = (searchQuery: string) => {
    stopWaiting();
    registry.set(draftAtom, { ...draft(), searchQuery });
    if (searchQuery.trim() === "") {
      search();
      return;
    }
    typing = Effect.runFork(
      Effect.scoped(
        Effect.gen(function* () {
          // A click may follow a link: the page it leaves keeps its words.
          yield* listen(document, "click", search, { capture: true });
          yield* Effect.sleep(REMOTE_SEARCH_DEBOUNCE_MS);
          yield* Effect.sync(search);
        })
      )
    );
  };

  const update = (change: (prev: CardsSearchState) => CardsSearchState) => {
    const { readUrl, view, weekStart, writeUrl } = page();
    const base = searchStateOf(readUrl(), draft(), { view, weekStart });
    const next = withTypeQualifiersAsFilters(change(base));
    if (next === base) {
      return;
    }
    stopWaiting();
    const words = comparableSearch({
      ...EMPTY_SEARCH_URL_STATE,
      q: buildCardsSearchTerms(next),
      types: next.filterTags,
    });
    registry.set(draftAtom, {
      keywordTags: next.keywordTags,
      q: words.q,
      qualifierChips: next.qualifierChips,
      searchQuery: next.searchQuery,
    });
    writeUrl((current) => withUrlFilters(current, next, words));
  };

  return {
    draftAtom,
    fallbackSeed,
    /** Leaves words still being typed out of the URL. */
    stop: stopWaiting,
    /** Shows the URL's search when it moved without the box: Back, or a link. */
    follow: (moved: SearchUrlState) => {
      const { q } = comparableSearch(moved);
      const held = draft().q;
      if (q !== held && comparableQ(page().readUrl().q) !== held) {
        stopWaiting();
        registry.set(draftAtom, draftFromUrl(q));
      }
    },
    /** Drops a picked order the words no longer need, and gives a shuffle its seed. */
    tidy: (shown: SearchUrlState, folderQuery: string | undefined) => {
      const { writeUrl } = page();
      if (shown.sortPicked === true && !ranksWords(shown, folderQuery)) {
        writeUrl(({ sortPicked: _picked, ...current }) => current, {
          replace: true,
        });
      }
      if (isSeededSort(shown.sort) && shown.seed === undefined) {
        writeUrl(
          (current) =>
            isSeededSort(current.sort) && current.seed === undefined
              ? { ...current, seed: fallbackSeed }
              : current,
          { replace: true }
        );
      }
    },
    addFilter: (filter: CardType) =>
      update((prev) =>
        prev.filterTags.includes(filter)
          ? prev
          : { ...prev, filterTags: [...prev.filterTags, filter] }
      ),
    addKeywordTag: (keyword: string) => {
      const word = keyword.trim().toLowerCase();
      if (word) {
        update((prev) =>
          prev.keywordTags.includes(word)
            ? prev
            : { ...prev, keywordTags: [...prev.keywordTags, word] }
        );
      }
    },
    addQualifier: (qualifier: string) => {
      const chips = qualifierChipsFromText(qualifier);
      if (chips.length > 0) {
        update((prev) => {
          const qualifierChips = addChips(prev.qualifierChips, chips);
          return qualifierChips === prev.qualifierChips
            ? prev
            : { ...prev, qualifierChips };
        });
      }
    },
    backspace: () => update(applyBackspaceToCardsSearchState),
    clear: () => update(() => createInitialCardsSearchState()),
    enter: () => {
      const { navigateView, view, weekStart } = page();
      const command = resolveQuickSearchCommand(draft().searchQuery);
      if (command && view !== undefined && navigateView) {
        type("");
        navigateView(quickCommandTarget(command, view));
        return;
      }
      update((prev) =>
        applyEnterToCardsSearchState(prev, { now: new Date(), weekStart })
      );
    },
    removeFilter: (filter: CardType) =>
      update((prev) => ({
        ...prev,
        filterTags: without(prev.filterTags, filter),
      })),
    removeHex: (hex: string) =>
      update((prev) => ({
        ...prev,
        hexFilters: without(prev.hexFilters, hex),
      })),
    removeHue: (hue: ColorHueBucket) =>
      update((prev) => ({
        ...prev,
        hueFilters: without(prev.hueFilters, hue),
      })),
    removeKeyword: (keyword: string) =>
      update((prev) => ({
        ...prev,
        keywordTags: without(prev.keywordTags, keyword),
      })),
    removeQualifier: (qualifier: string) =>
      update((prev) => ({
        ...prev,
        qualifierChips: without(prev.qualifierChips, qualifier),
      })),
    removeStyle: (style: VisualStyle) =>
      update((prev) => ({
        ...prev,
        styleFilters: without(prev.styleFilters, style),
      })),
    removeTag: () => update((prev) => ({ ...prev, tagFilter: "" })),
    reshuffle: (options?: SearchUrlWriteOptions) =>
      page().writeUrl(
        (current) => ({
          ...current,
          seed: nextShuffleSeed(
            isSeededSort(current.sort) ? current.seed : undefined
          ),
          sort: current.sort === "revisit" ? "revisit" : "shuffle",
        }),
        options
      ),
    setSort: (next: LibrarySort, options?: SearchUrlWriteOptions) => {
      const { folderQuery, writeUrl } = page();
      writeUrl((current) => {
        const { seed, sortPicked: _picked, ...rest } = current;
        let nextSeed: number | undefined;
        if (isSeededSort(next)) {
          nextSeed = current.sort === next ? seed : nextShuffleSeed();
        }
        return {
          ...rest,
          sort: next,
          ...(nextSeed === undefined ? {} : { seed: nextSeed }),
          ...(next === "newest" && ranksWords(current, folderQuery)
            ? { sortPicked: true }
            : {}),
        };
      }, options);
    },
    setTimeFilter: (timeFilter: TimeFilter | null) =>
      update((prev) => ({ ...prev, timeFilter })),
    show: (next: Partial<SearchUrlState>) =>
      page().writeUrl((current) => ({ ...current, ...next })),
    toggleFilter: (filter: CardType) =>
      update((prev) => ({
        ...prev,
        filterTags: prev.filterTags.includes(filter)
          ? without(prev.filterTags, filter)
          : [...prev.filterTags, filter],
      })),
    type,
  };
};
