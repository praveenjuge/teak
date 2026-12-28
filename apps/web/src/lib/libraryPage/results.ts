import type { TeakTranslator } from "@teak/shared/i18n";
import {
  combineSearchQueries,
  filterLocalCards,
  parseSearchQuery,
} from "@teak/shared";
import type { CardType } from "@teak/shared/constants";
import { describeKeywordChip } from "@/components/search/searchSuggestions";
import type { makeSearch, readSearch } from "@/lib/cardsSearch";
import type { ClientCard } from "@/lib/cardTypes";
import type { Translations } from "@/lib/i18n";
import { keywordChipsFilter, searchHasFilters } from "@/lib/noResults";
import { timeFilterLabel } from "@/lib/timeFilterLabel";

export type ShownSearch = ReturnType<typeof readSearch>;
type Search = ReturnType<typeof makeSearch>;

export interface SearchResults {
  readonly cards: readonly ClientCard[];
  /** Those the search found by meaning only. */
  readonly related: ReadonlySet<string>;
}

const NONE_RELATED: ReadonlySet<string> = new Set();

/** The server marks the cards that don't hold a search's words. */
const relatedIds = (cards: readonly ClientCard[]): ReadonlySet<string> =>
  new Set(cards.flatMap((card) => (card.matchedByMeaning ? [card.id] : [])));

/**
 * The loaded cards a search shows. They narrow as someone types, before the
 * server answers; `answered` says the cards are its answer to these words.
 */
export const searchResults = (
  {
    hasActiveSearch,
    isSearchPending,
    searchState,
    searchTerms,
    sort,
  }: Pick<
    ShownSearch,
    | "hasActiveSearch"
    | "isSearchPending"
    | "searchState"
    | "searchTerms"
    | "sort"
  >,
  folderQuery: string | undefined,
  cards: readonly ClientCard[],
  answered: boolean
): SearchResults => {
  const filters =
    hasActiveSearch ||
    (folderQuery !== undefined &&
      parseSearchQuery(folderQuery).canonical !== "");
  if (!filters) {
    return { cards, related: NONE_RELATED };
  }
  const terms =
    folderQuery === undefined
      ? searchTerms
      : combineSearchQueries(folderQuery, searchTerms);
  if (terms === null) {
    return { cards: [], related: NONE_RELATED };
  }
  // The answer is for exactly these words, so the server's own text match
  // stands: OCR text and the like the card in the list doesn't carry.
  const current = answered && !isSearchPending;
  const options = {
    createdAtRange: searchState.timeFilter?.range,
    favoritesOnly: searchState.showFavoritesOnly,
    hexFilters: searchState.hexFilters,
    hueFilters: searchState.hueFilters,
    searchTerms: terms,
    showArchivedOnly: searchState.showArchivedOnly,
    showTrashOnly: searchState.showTrashOnly,
    sort,
    styleFilters: searchState.styleFilters,
    tag: searchState.tagFilter,
    textMatchedByServer: current,
    types: searchState.filterTags,
  };
  const matched = filterLocalCards([...cards], options);
  return {
    cards: matched,
    related: current ? relatedIds(matched) : NONE_RELATED,
  };
};

export interface SearchChip {
  readonly key: string;
  readonly label: string;
  readonly remove: (search: Search) => void;
}

/** What narrows a search, each part removable on its own. */
export const searchChips = (
  { searchState }: Pick<ShownSearch, "searchState">,
  { intl, locale, t }: Translations
): SearchChip[] => {
  const {
    filterTags,
    keywordTags,
    qualifierChips = [],
    tagFilter,
    timeFilter,
  } = searchState;
  const types: TeakTranslator<"cards.types"> = t("cards.types");
  return [
    ...(tagFilter
      ? [
          {
            key: "tag-filter",
            label: `#${tagFilter}`,
            remove: (search: Search) => search.removeTag(),
          },
        ]
      : []),
    ...qualifierChips.map((chip) => ({
      key: `qualifier-${chip}`,
      label: chip,
      remove: (search: Search) => search.removeQualifier(chip),
    })),
    ...keywordTags.map((keyword) => {
      const { excluded, label } = describeKeywordChip(keyword);
      return {
        key: `keyword-${keyword}`,
        label: excluded ? `−${label}` : label,
        remove: (search: Search) => search.removeKeyword(keyword),
      };
    }),
    ...(timeFilter
      ? [
          {
            key: "time-filter",
            label: timeFilterLabel(timeFilter, t("search.dates"), {
              english: locale === "en",
              locale: intl,
            }),
            remove: (search: Search) => search.setTimeFilter(null),
          },
        ]
      : []),
    ...filterTags.map((type: CardType) => ({
      key: `type-${type}`,
      label: types(type),
      remove: (search: Search) => search.removeFilter(type),
    })),
  ];
};

/** Something other than words narrows the search: a tag, type, date, color or favorites. */
export const narrowsBeyondWords = ({
  searchState,
}: Pick<ShownSearch, "searchState">): boolean =>
  searchHasFilters(searchState) || keywordChipsFilter(searchState.keywordTags);
