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
import { Effect } from "effect";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { useCallback, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { listen, useScoped, useScopedLayout } from "@/lib/scoped";
import type { SearchBarProps } from "../components/search";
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
} from "../lib/cardsSearchState";
import { isImeComposing } from "../lib/keyboardShortcuts";
import {
  type LibraryView,
  libraryViewFlags,
  quickCommandTarget,
} from "../lib/libraryViews";
import {
  comparableSearch,
  EMPTY_SEARCH_URL_STATE,
  isSeededSort,
  type LibrarySort,
  queryOrder,
  type SearchUrlState,
  sameMembers,
} from "../lib/searchUrlState";
import { useDebouncedValue } from "./useDebouncedValue";

/** A change to the URL's search, made from the search it has now. */
export type SearchUrlUpdate = (current: SearchUrlState) => SearchUrlState;

export interface SearchUrlWriteOptions {
  /**
   * Replace the URL's entry even for a new sort, type, tag or filter, which
   * otherwise is a step Back returns from.
   */
  replace?: boolean;
}

export interface UseCardsSearchControllerOptions {
  folderId?: Id<"folders">;
  folderQuery?: string;
  onNavigateView?: (view: LibraryView) => void;
  /** Writes a change to the URL's search. */
  onUrlStateChange: (
    update: SearchUrlUpdate,
    options?: SearchUrlWriteOptions
  ) => void;
  /**
   * The URL's search right now, which leads `urlState` while a write is on
   * its way to the page.
   */
  readUrlState: () => SearchUrlState;
  /** The search the URL holds, as the page last rendered it. */
  urlState: SearchUrlState;
  view?: LibraryView;
  weekStart?: 0 | 1;
}

export interface UseCardsSearchControllerResult {
  addFilter: (filter: CardType) => void;
  addKeywordTag: (keyword: string) => void;
  addQualifier: (qualifier: string) => void;
  clearAllFilters: () => void;
  filterTags: CardType[];
  folderId?: Id<"folders">;
  folderQuery?: string;
  hasActiveSearch: boolean;
  hasNoFilters: boolean;
  hasNoSearchFilters: boolean;
  hexFilters: string[];
  hueFilters: ColorHueBucket[];
  /** Typed words the URL, and so the results, don't hold yet. */
  isSearchPending: boolean;
  keywordTags: string[];
  librarySort: LibrarySort;
  qualifierChips: string[];
  queryArgs: CardsSearchQueryArgs;
  resetKey: string;
  reshuffle: (options?: SearchUrlWriteOptions) => void;
  searchBarProps: SearchBarProps;
  searchQuery: string;
  /** Everything the search box holds, typed words included. */
  searchState: CardsSearchState;
  searchTerms: string;
  setSort: (sort: LibrarySort, options?: SearchUrlWriteOptions) => void;
  setTimeFilter: (timeFilter: TimeFilter | null) => void;
  showArchivedOnly: boolean;
  showFavoritesOnly: boolean;
  /** Shows another search on this page, such as `like:` a card. */
  showSearch: (search: Partial<SearchUrlState>) => void;
  showTrashOnly: boolean;
  shuffleSeed?: number;
  sort: CardListSort;
  styleFilters: VisualStyle[];
  tagFilter: string;
  timeFilter: TimeFilter | null;
}

/**
 * The search box's own state: its chips and typed words. Everything else
 * (types, tag, colors, dates, sort) is read from the URL. `q` is the URL
 * search these chips stand for; a URL that moves to another one, by Back,
 * Forward or a link, shows that one instead.
 */
interface SearchDraft {
  keywordTags: string[];
  q: string;
  qualifierChips: string[];
  searchQuery: string;
}

// The URL search as the page compares it: a `type:` moves into the types.
const comparableQ = (q: string): string =>
  comparableSearch({ ...EMPTY_SEARCH_URL_STATE, q }).q;

// A URL's search reads into the chips pressing Enter on it would make.
const draftFromUrl = (q: string): SearchDraft => ({
  ...cardsSearchStateFromQuery(q),
  q,
});

/** The URL with its search words set to `q`, any `type:` as a picked type. */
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

export function useCardsSearchController(
  options: UseCardsSearchControllerOptions
): UseCardsSearchControllerResult {
  const {
    weekStart = 0,
    onNavigateView,
    onUrlStateChange,
    readUrlState,
    urlState,
    view,
    folderId,
    folderQuery,
  } = options;
  const urlSearch = useMemo(() => comparableSearch(urlState), [urlState]);
  const [draft, setDraft] = useState(() => draftFromUrl(urlSearch.q));
  const draftRef = useRef(draft);
  useScopedLayout(
    () =>
      Effect.sync(() => {
        draftRef.current = draft;
      }),
    [draft]
  );

  const isSearchQueryEmpty = draft.searchQuery.trim() === "";
  // Clearing the search shows everything at once.
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useDebouncedValue(
    draft.searchQuery,
    isSearchQueryEmpty ? 0 : REMOTE_SEARCH_DEBOUNCE_MS
  );

  // Back, Forward or a link moved the URL to another search: show it. The
  // page's own write is on its way when the URL right now already holds it.
  if (urlSearch.q !== draft.q && comparableQ(readUrlState().q) !== draft.q) {
    setDraft(draftFromUrl(urlSearch.q));
    setDebouncedSearchQuery("");
  }

  const update = useCallback(
    (change: (prev: CardsSearchState) => CardsSearchState) => {
      const url = readUrlState();
      const base = searchStateOf(url, draftRef.current, { view, weekStart });
      const next = withTypeQualifiersAsFilters(change(base));
      if (next === base) {
        return;
      }
      const words = comparableSearch({
        ...EMPTY_SEARCH_URL_STATE,
        q: buildCardsSearchTerms(next),
        types: next.filterTags,
      });
      const nextDraft: SearchDraft = {
        keywordTags: next.keywordTags,
        q: words.q,
        qualifierChips: next.qualifierChips,
        searchQuery: next.searchQuery,
      };
      draftRef.current = nextDraft;
      setDraft(nextDraft);
      setDebouncedSearchQuery(next.searchQuery);
      onUrlStateChange((current) => {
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
          ...(next.styleFilters.length > 0
            ? { styles: next.styleFilters }
            : {}),
          ...(next.hueFilters.length > 0 ? { hues: next.hueFilters } : {}),
          ...(next.hexFilters.length > 0 ? { hexes: next.hexFilters } : {}),
          ...(next.timeFilter ? { date: next.timeFilter.label } : {}),
        };
      });
    },
    [onUrlStateChange, readUrlState, setDebouncedSearchQuery, view, weekStart]
  );

  // Typed words reach the URL once typing pauses, replacing its entry.
  const typedText = isSearchQueryEmpty ? "" : debouncedSearchQuery;
  useScopedLayout(
    () =>
      Effect.sync(() => {
        const current = readUrlState();
        const words = withSearchWords(
          current,
          pillsQuery(draftRef.current, typedText)
        );
        if (
          isSameSearch(words.q, draftRef.current.q) &&
          sameMembers(words.types, current.types)
        ) {
          return;
        }
        const nextDraft = { ...draftRef.current, q: words.q };
        draftRef.current = nextDraft;
        setDraft(nextDraft);
        onUrlStateChange((latest) =>
          withSearchWords(latest, pillsQuery(nextDraft, typedText))
        );
      }),
    [onUrlStateChange, readUrlState, typedText]
  );

  // A URL write after a navigation has started cancels that navigation, so
  // a click applies the typed text before its own handlers run.
  useScoped(
    () =>
      isSearchQueryEmpty || debouncedSearchQuery === draft.searchQuery
        ? Effect.void
        : listen(
            document,
            "click",
            () => flushSync(() => setDebouncedSearchQuery(draft.searchQuery)),
            { capture: true }
          ),
    [
      debouncedSearchQuery,
      draft.searchQuery,
      isSearchQueryEmpty,
      setDebouncedSearchQuery,
    ]
  );

  const searchState = useMemo(
    () => searchStateOf(urlState, draft, { view, weekStart }),
    [draft, urlState, view, weekStart]
  );

  // Words count whether they are still typed or already chips, so Enter
  // never takes a search out of Best match.
  const canSortByRelevance =
    semanticSearchText(urlSearch.q, folderQuery) !== "";
  const sortPicked = urlState.sortPicked === true;
  // Newest over Best match means nothing once there's nothing to match.
  useScoped(
    () =>
      Effect.sync(() => {
        if (sortPicked && !canSortByRelevance) {
          onUrlStateChange(({ sortPicked: _picked, ...current }) => current, {
            replace: true,
          });
        }
      }),
    [canSortByRelevance, onUrlStateChange, sortPicked]
  );

  // A shuffle the URL gives no seed for gets one, named in the URL so a
  // reload keeps the same order.
  const [fallbackSeed] = useState(() => nextShuffleSeed());
  const seededWithoutSeed =
    isSeededSort(urlState.sort) && urlState.seed === undefined;
  useScoped(
    () =>
      Effect.sync(() => {
        if (seededWithoutSeed) {
          onUrlStateChange(
            (current) =>
              isSeededSort(current.sort) && current.seed === undefined
                ? { ...current, seed: fallbackSeed }
                : current,
            { replace: true }
          );
        }
      }),
    [fallbackSeed, onUrlStateChange, seededWithoutSeed]
  );
  const order = useMemo<CardsOrder>(
    () =>
      isSeededSort(urlState.sort)
        ? { seed: urlState.seed ?? fallbackSeed, sort: urlState.sort }
        : { sort: urlState.sort },
    [fallbackSeed, urlState.seed, urlState.sort]
  );
  const effectiveOrder = useMemo(
    () => effectiveCardsOrder(order, canSortByRelevance, sortPicked),
    [canSortByRelevance, order, sortPicked]
  );
  const librarySort = effectiveOrder.sort;
  const { shuffleSeed, sort } = queryOrder(effectiveOrder);

  const setSort = useCallback(
    (next: LibrarySort, writeOptions?: SearchUrlWriteOptions) => {
      onUrlStateChange((current) => {
        const { seed, sortPicked: _picked, ...rest } = current;
        let nextSeed: number | undefined;
        if (isSeededSort(next)) {
          nextSeed = current.sort === next ? seed : nextShuffleSeed();
        }
        return {
          ...rest,
          sort: next,
          ...(nextSeed === undefined ? {} : { seed: nextSeed }),
          ...(next === "newest" && canSortByRelevance
            ? { sortPicked: true }
            : {}),
        };
      }, writeOptions);
    },
    [canSortByRelevance, onUrlStateChange]
  );
  const reshuffle = useCallback(
    (writeOptions?: SearchUrlWriteOptions) => {
      onUrlStateChange(
        (current) => ({
          ...current,
          seed: nextShuffleSeed(
            isSeededSort(current.sort) ? current.seed : undefined
          ),
          sort: current.sort === "revisit" ? "revisit" : "shuffle",
        }),
        writeOptions
      );
    },
    [onUrlStateChange]
  );

  const showSearch = useCallback(
    (search: Partial<SearchUrlState>) => {
      onUrlStateChange((current) => ({ ...current, ...search }));
    },
    [onUrlStateChange]
  );

  // What the results are for: the URL's search, not the words still typed.
  const queryArgs = useMemo(
    () => ({
      ...buildCardsSearchQueryArgs({
        ...searchState,
        keywordTags: [],
        qualifierChips: [],
        searchQuery: urlSearch.q,
      }),
      ...orderQueryArgs(effectiveOrder),
      ...(folderId ? { folderId } : {}),
      ...(folderId && folderQuery !== undefined ? { folderQuery } : {}),
    }),
    [effectiveOrder, folderId, folderQuery, searchState, urlSearch.q]
  );

  const searchTerms = useMemo(
    () => buildCardsSearchTerms(searchState),
    [searchState]
  );
  const hasActiveSearch = useMemo(
    () => getHasActiveSearch(searchState),
    [searchState]
  );
  const isSearchPending = !isSameSearch(comparableQ(searchTerms), urlSearch.q);

  const resetKey = useMemo(
    () =>
      `${buildCardsSearchResetKey(searchState)}::${sort}${
        shuffleSeed === undefined ? "" : `:${shuffleSeed}`
      }`,
    [searchState, shuffleSeed, sort]
  );

  const hasNoFilters = useMemo(
    () => getHasNoFilters(searchState),
    [searchState]
  );
  const hasNoSearchFilters = useMemo(
    () =>
      getHasNoFilters({
        ...searchState,
        showArchivedOnly: false,
        showFavoritesOnly: false,
        showTrashOnly: false,
      }),
    [searchState]
  );

  const onSearchChange = useCallback((value: string) => {
    setDraft((prev) => {
      const next = { ...prev, searchQuery: value };
      draftRef.current = next;
      return next;
    });
  }, []);

  const onKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLInputElement>) => {
      if (isImeComposing(e)) {
        return;
      }
      if (e.key === "Enter") {
        const command = resolveQuickSearchCommand(e.currentTarget.value);
        if (command && view !== undefined && onNavigateView) {
          onSearchChange("");
          onNavigateView(quickCommandTarget(command, view));
          return;
        }
        update((prev) =>
          applyEnterToCardsSearchState(prev, { weekStart, now: new Date() })
        );
        return;
      }

      if (e.key === "Backspace") {
        update((prev) => applyBackspaceToCardsSearchState(prev));
      }
    },
    [onNavigateView, onSearchChange, update, view, weekStart]
  );

  const addFilter = useCallback(
    (filter: CardType) => {
      update((prev) =>
        prev.filterTags.includes(filter)
          ? prev
          : { ...prev, filterTags: [...prev.filterTags, filter] }
      );
    },
    [update]
  );

  const addQualifier = useCallback(
    (qualifier: string) => {
      const chips = qualifierChipsFromText(qualifier);
      if (chips.length === 0) {
        return;
      }
      update((prev) => {
        const qualifierChips = addChips(prev.qualifierChips, chips);
        return qualifierChips === prev.qualifierChips
          ? prev
          : { ...prev, qualifierChips };
      });
    },
    [update]
  );

  const addKeywordTag = useCallback(
    (keyword: string) => {
      const normalizedKeyword = keyword.trim().toLowerCase();
      if (!normalizedKeyword) {
        return;
      }
      update((prev) =>
        prev.keywordTags.includes(normalizedKeyword)
          ? prev
          : { ...prev, keywordTags: [...prev.keywordTags, normalizedKeyword] }
      );
    },
    [update]
  );

  const clearAllFilters = useCallback(() => {
    update(() => createInitialCardsSearchState());
  }, [update]);

  const setTimeFilter = useCallback(
    (timeFilter: TimeFilter | null) => {
      update((prev) => ({ ...prev, timeFilter }));
    },
    [update]
  );

  const searchBarProps = useMemo<SearchBarProps>(
    () => ({
      searchQuery: searchState.searchQuery,
      onSearchChange,
      onKeyDown,
      keywordTags: searchState.keywordTags,
      timeFilter: searchState.timeFilter,
      filterTags: searchState.filterTags,
      styleFilters: searchState.styleFilters,
      hueFilters: searchState.hueFilters,
      hexFilters: searchState.hexFilters,
      onRemoveFilter: (filter) =>
        update((prev) => ({
          ...prev,
          filterTags: prev.filterTags.filter((tag) => tag !== filter),
        })),
      onToggleFilter: (filter) =>
        update((prev) => ({
          ...prev,
          filterTags: prev.filterTags.includes(filter)
            ? prev.filterTags.filter((tag) => tag !== filter)
            : [...prev.filterTags, filter],
        })),
      onRemoveStyleFilter: (style) =>
        update((prev) => ({
          ...prev,
          styleFilters: prev.styleFilters.filter(
            (activeStyle) => activeStyle !== style
          ),
        })),
      onRemoveHueFilter: (hue) =>
        update((prev) => ({
          ...prev,
          hueFilters: prev.hueFilters.filter((activeHue) => activeHue !== hue),
        })),
      onRemoveHexFilter: (hex) =>
        update((prev) => ({
          ...prev,
          hexFilters: prev.hexFilters.filter((activeHex) => activeHex !== hex),
        })),
      onRemoveKeyword: (keyword) =>
        update((prev) => ({
          ...prev,
          keywordTags: prev.keywordTags.filter((tag) => tag !== keyword),
        })),
      qualifierChips: searchState.qualifierChips,
      onAddQualifier: addQualifier,
      onRemoveQualifier: (qualifier) =>
        update((prev) => ({
          ...prev,
          qualifierChips: prev.qualifierChips.filter(
            (chip) => chip !== qualifier
          ),
        })),
      onRemoveTimeFilter: () =>
        update((prev) => ({ ...prev, timeFilter: null })),
      tagFilter: searchState.tagFilter,
      onRemoveTagFilter: () => update((prev) => ({ ...prev, tagFilter: "" })),
      onClearAll: clearAllFilters,
      sort: librarySort,
      canSortByRelevance,
      onSortChange: setSort,
      onReshuffle: reshuffle,
    }),
    [
      addQualifier,
      canSortByRelevance,
      clearAllFilters,
      librarySort,
      onKeyDown,
      onSearchChange,
      reshuffle,
      searchState,
      setSort,
      update,
    ]
  );

  return {
    searchQuery: searchState.searchQuery,
    keywordTags: searchState.keywordTags,
    librarySort,
    qualifierChips: searchState.qualifierChips,
    filterTags: searchState.filterTags,
    folderId,
    folderQuery,
    styleFilters: searchState.styleFilters,
    hueFilters: searchState.hueFilters,
    hexFilters: searchState.hexFilters,
    tagFilter: searchState.tagFilter,
    showArchivedOnly: searchState.showArchivedOnly,
    showFavoritesOnly: searchState.showFavoritesOnly,
    showTrashOnly: searchState.showTrashOnly,
    timeFilter: searchState.timeFilter,
    searchState,
    searchTerms,
    queryArgs,
    hasActiveSearch,
    isSearchPending,
    resetKey,
    hasNoFilters,
    hasNoSearchFilters,
    setTimeFilter,
    addFilter,
    addKeywordTag,
    addQualifier,
    clearAllFilters,
    searchBarProps,
    reshuffle,
    setSort,
    showSearch,
    shuffleSeed,
    sort,
  };
}
