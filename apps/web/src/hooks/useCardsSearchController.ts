import { useAtomValue } from "@effect/atom-react";
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import type { Id } from "@teak/api/appApi/model";
import type { CardListSort, TimeFilter } from "@teak/shared";
import type {
  CardType,
  ColorHueBucket,
  VisualStyle,
} from "@teak/shared/constants";
import { Effect } from "effect";
import { useContext, useMemo, useRef, useState } from "react";
import {
  makeSearch,
  readSearch,
  type SearchPage,
  type SearchUrlUpdate,
  type SearchUrlWriteOptions,
} from "@/lib/cardsSearch";
import { useScoped, useScopedLayout } from "@/lib/scoped";
import type { SearchBarProps } from "../components/search";
import type {
  CardsSearchQueryArgs,
  CardsSearchState,
} from "../lib/cardsSearchState";
import type { LibraryView } from "../lib/libraryViews";
import type { LibrarySort, SearchUrlState } from "../lib/searchUrlState";

export type { SearchUrlUpdate, SearchUrlWriteOptions } from "@/lib/cardsSearch";

export interface UseCardsSearchControllerOptions {
  folderId?: Id<"folders">;
  folderQuery?: string;
  onNavigateView?: (view: LibraryView) => void;
  onUrlStateChange: (
    update: SearchUrlUpdate,
    options?: SearchUrlWriteOptions
  ) => void;
  readUrlState: () => SearchUrlState;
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
  isSearchPending: boolean;
  keywordTags: string[];
  librarySort: LibrarySort;
  qualifierChips: string[];
  queryArgs: CardsSearchQueryArgs;
  resetKey: string;
  reshuffle: (options?: SearchUrlWriteOptions) => void;
  searchBarProps: SearchBarProps;
  searchQuery: string;
  searchState: CardsSearchState;
  searchTerms: string;
  setSort: (sort: LibrarySort, options?: SearchUrlWriteOptions) => void;
  setTimeFilter: (timeFilter: TimeFilter | null) => void;
  showArchivedOnly: boolean;
  showFavoritesOnly: boolean;
  showSearch: (search: Partial<SearchUrlState>) => void;
  showTrashOnly: boolean;
  shuffleSeed?: number;
  sort: CardListSort;
  styleFilters: VisualStyle[];
  tagFilter: string;
  timeFilter: TimeFilter | null;
}

/** `lib/cardsSearch.ts` for the screens React still draws. */
export function useCardsSearchController({
  folderId,
  folderQuery,
  onNavigateView,
  onUrlStateChange,
  readUrlState,
  urlState,
  view,
  weekStart = 0,
}: UseCardsSearchControllerOptions): UseCardsSearchControllerResult {
  const registry = useContext(RegistryContext);
  const page: SearchPage = {
    folderId,
    folderQuery,
    navigateView: onNavigateView,
    readUrl: readUrlState,
    view,
    weekStart,
    writeUrl: onUrlStateChange,
  };
  const pageRef = useRef(page);
  useScopedLayout(() =>
    Effect.sync(() => {
      pageRef.current = page;
    })
  );
  const [search] = useState(() =>
    makeSearch(registry, () => pageRef.current, urlState)
  );
  const draft = useAtomValue(search.draftAtom);
  useScopedLayout(
    () => Effect.sync(() => search.follow(urlState)),
    [search, urlState]
  );
  useScoped(
    () => Effect.sync(() => search.tidy(urlState, folderQuery)),
    [folderQuery, search, urlState]
  );
  useScoped(
    () => Effect.addFinalizer(() => Effect.sync(search.stop)),
    [search]
  );

  const shown = useMemo(
    () =>
      readSearch(
        urlState,
        draft,
        { folderId, folderQuery, view, weekStart },
        search.fallbackSeed
      ),
    [draft, folderId, folderQuery, search, urlState, view, weekStart]
  );
  const { canSortByRelevance, librarySort, searchState } = shown;
  const searchBarProps = useMemo<SearchBarProps>(
    () => ({
      canSortByRelevance,
      filterTags: searchState.filterTags,
      hexFilters: searchState.hexFilters,
      hueFilters: searchState.hueFilters,
      keywordTags: searchState.keywordTags,
      onAddQualifier: search.addQualifier,
      onBackspace: search.backspace,
      onClearAll: search.clear,
      onEnter: search.enter,
      onRemoveFilter: search.removeFilter,
      onRemoveHexFilter: search.removeHex,
      onRemoveHueFilter: search.removeHue,
      onRemoveKeyword: search.removeKeyword,
      onRemoveQualifier: search.removeQualifier,
      onRemoveStyleFilter: search.removeStyle,
      onRemoveTagFilter: search.removeTag,
      onRemoveTimeFilter: () => search.setTimeFilter(null),
      onReshuffle: search.reshuffle,
      onSearchChange: search.type,
      onSortChange: search.setSort,
      onToggleFilter: search.toggleFilter,
      qualifierChips: searchState.qualifierChips,
      searchQuery: searchState.searchQuery,
      sort: librarySort,
      styleFilters: searchState.styleFilters,
      tagFilter: searchState.tagFilter,
      timeFilter: searchState.timeFilter,
    }),
    [canSortByRelevance, librarySort, search, searchState]
  );

  return {
    ...searchState,
    ...shown,
    addFilter: search.addFilter,
    addKeywordTag: search.addKeywordTag,
    addQualifier: search.addQualifier,
    clearAllFilters: search.clear,
    folderId,
    folderQuery,
    reshuffle: search.reshuffle,
    searchBarProps,
    setSort: search.setSort,
    setTimeFilter: search.setTimeFilter,
    showSearch: search.show,
  };
}
