import { useState } from "react";
import type { makeSearch } from "@/lib/cardsSearch";
import type { ShownSearch } from "@/lib/libraryPage/results";
import type { LibrarySort } from "@/lib/searchUrlState";
import { useSearchSuggestionSources } from "../../hooks/useSearchSuggestionSources";
import { SearchBar, type SearchBarProps } from "./SearchBar";

export interface CardsSearchHeaderProps
  extends Pick<
    SearchBarProps,
    | "HeaderActions"
    | "leading"
    | "lockedQuery"
    | "onSaveSearch"
    | "placeholder"
    | "revisit"
    | "similarAnchorTitle"
    | "title"
  > {
  onSortChange: (sort: LibrarySort) => void;
  search: ReturnType<typeof makeSearch>;
  shown: ShownSearch;
}

/** A library page's header, over its search in `lib/cardsSearch.ts`. */
export function CardsSearchHeader({
  search,
  shown: { canSortByRelevance, librarySort, searchState },
  ...header
}: CardsSearchHeaderProps) {
  const [active, setActive] = useState(searchState.qualifierChips.length > 0);
  const sources = useSearchSuggestionSources(active);
  return (
    <SearchBar
      {...header}
      canSortByRelevance={canSortByRelevance}
      filterTags={searchState.filterTags}
      hexFilters={searchState.hexFilters}
      hueFilters={searchState.hueFilters}
      keywordTags={searchState.keywordTags}
      onActivate={() => setActive(true)}
      onAddQualifier={search.addQualifier}
      onBackspace={search.backspace}
      onClearAll={search.clear}
      onEnter={search.enter}
      onRemoveFilter={search.removeFilter}
      onRemoveHexFilter={search.removeHex}
      onRemoveHueFilter={search.removeHue}
      onRemoveKeyword={search.removeKeyword}
      onRemoveQualifier={search.removeQualifier}
      onRemoveStyleFilter={search.removeStyle}
      onRemoveTagFilter={search.removeTag}
      onRemoveTimeFilter={() => search.setTimeFilter(null)}
      onReshuffle={search.reshuffle}
      onSearchChange={search.type}
      onToggleFilter={search.toggleFilter}
      qualifierChips={searchState.qualifierChips}
      searchQuery={searchState.searchQuery}
      sort={librarySort}
      styleFilters={searchState.styleFilters}
      suggestionSources={sources}
      tagFilter={searchState.tagFilter}
      timeFilter={searchState.timeFilter}
    />
  );
}
