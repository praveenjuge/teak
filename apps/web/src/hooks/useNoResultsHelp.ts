import { useIntlLocale, useTranslations, useUiLocale } from "@teak/i18n/react";
import { parseSearchQuery, type SearchExpression } from "@teak/shared";
import { useCallback, useMemo } from "react";
import type { RemovableSearchChip } from "@/components/search/NoSearchResults";
import { describeKeywordChip } from "@/components/search/searchSuggestions";
import type { V1Page } from "@/lib/appQueries";
import { APP_QUERY_ROOT } from "@/lib/appQueryClient";
import {
  type AppStore,
  type InfiniteData,
  skipToken,
  useAppStore,
  useQuery,
} from "@/lib/appStore";
import type { ClientCard } from "@/lib/cardTypes";
import { tagQueries } from "@/lib/queries/tags";
import {
  buildSearchVocabulary,
  suggestSearchSpelling,
} from "../lib/didYouMean";
import type { TagSummaryItem } from "../lib/tags";
import { timeFilterLabel } from "../lib/timeFilterLabel";
import type { UseCardsSearchControllerResult } from "./useCardsSearchController";

const SEARCH_SYNTAX = /^[-#(]|^[a-z]+:|^OR$/i;

/**
 * Whether anything but words narrows the search: a tag, type, date, color,
 * style or qualifier, or the favorites filter (which a new note wouldn't
 * pass, so the search would still find nothing).
 */
export const searchHasFilters = (search: {
  filterTags: readonly unknown[];
  hexFilters: readonly unknown[];
  hueFilters: readonly unknown[];
  qualifierChips?: readonly unknown[];
  showFavoritesOnly: boolean;
  styleFilters: readonly unknown[];
  tagFilter?: unknown;
  timeFilter?: unknown;
}): boolean =>
  Boolean(search.tagFilter || search.timeFilter || search.showFavoritesOnly) ||
  search.filterTags.length > 0 ||
  search.hexFilters.length > 0 ||
  search.hueFilters.length > 0 ||
  search.styleFilters.length > 0 ||
  (search.qualifierChips?.length ?? 0) > 0;

const hasQualifier = (expression: SearchExpression): boolean => {
  if (expression.op === "qualifier") {
    return true;
  }
  if (expression.op === "not") {
    return hasQualifier(expression.item);
  }
  return expression.op === "and" || expression.op === "or"
    ? expression.items.some(hasQualifier)
    : false;
};

/**
 * Whether a word chip still narrows like a filter: a group such as
 * `(tag:a OR tag:b)` stays one word chip but filters by tag.
 */
export const keywordChipsFilter = (keywords: readonly string[]): boolean =>
  keywords.some((keyword) => {
    const { expression } = parseSearchQuery(keyword);
    return expression ? hasQualifier(expression) : false;
  });

/**
 * The text a search that found nothing would save as a note: its words,
 * when the search is only words (no filters, no search syntax).
 */
export const searchNoteText = (
  searchTerms: string,
  hasFilters: boolean
): string | null => {
  const words = searchTerms.trim();
  if (
    hasFilters ||
    !words ||
    words.split(/\s+/).some((word) => SEARCH_SYNTAX.test(word))
  ) {
    return null;
  }
  return words;
};

const seenCards = (client: AppStore): ClientCard[] =>
  client
    .getQueriesData<InfiniteData<V1Page<ClientCard>>>({
      queryKey: [APP_QUERY_ROOT, "listLibraryCards"],
    })
    .flatMap(([, data]) => data?.pages.flatMap((page) => page.items) ?? []);

export function useNoResultsHelp({
  controller,
  foundNothing,
  folderNames,
}: {
  controller: UseCardsSearchControllerResult;
  folderNames: readonly string[] | undefined;
  foundNothing: boolean;
}): {
  chips: RemovableSearchChip[];
  /** Something other than words narrows the search: a tag, type, date, color or favorites. */
  hasFilters: boolean;
  noteText: string | null;
  suggestion: string | null;
  applySuggestion: (search: string) => void;
} {
  const tTypes = useTranslations("cards.types");
  const tDates = useTranslations("search.dates");
  const intlLocale = useIntlLocale();
  const uiLocale = useUiLocale();
  const {
    filterTags,
    hexFilters,
    hueFilters,
    searchBarProps,
    showFavoritesOnly,
    styleFilters,
    searchTerms,
    showSearch,
    tagFilter,
    timeFilter,
  } = controller;
  const queryClient = useAppStore();
  const wantsSuggestion = foundNothing && searchTerms !== "";
  const tagSummary = useQuery(
    tagQueries.summary(wantsSuggestion ? {} : skipToken)
  ).data;
  const suggestion = useMemo(() => {
    if (!wantsSuggestion) {
      return null;
    }
    const vocabulary = buildSearchVocabulary([
      ...(tagSummary?.items ?? []).map((item: TagSummaryItem) => item.name),
      ...(folderNames ?? []),
      ...seenCards(queryClient).map(
        (card) => card.metadataTitle ?? card.content
      ),
    ]);
    return suggestSearchSpelling(searchTerms, vocabulary);
  }, [folderNames, queryClient, searchTerms, tagSummary, wantsSuggestion]);
  const applySuggestion = useCallback(
    (search: string) => showSearch({ q: search }),
    [showSearch]
  );

  const chips: RemovableSearchChip[] = [];
  if (tagFilter) {
    chips.push({
      key: "tag-filter",
      label: `#${tagFilter}`,
      onRemove: () => searchBarProps.onRemoveTagFilter?.(),
    });
  }
  for (const chip of searchBarProps.qualifierChips ?? []) {
    chips.push({
      key: `qualifier-${chip}`,
      label: chip,
      onRemove: () => searchBarProps.onRemoveQualifier?.(chip),
    });
  }
  for (const keyword of searchBarProps.keywordTags) {
    const { excluded, label } = describeKeywordChip(keyword);
    chips.push({
      key: `keyword-${keyword}`,
      label: excluded ? `−${label}` : label,
      onRemove: () => searchBarProps.onRemoveKeyword(keyword),
    });
  }
  if (timeFilter) {
    chips.push({
      key: "time-filter",
      label: timeFilterLabel(timeFilter, tDates, {
        english: uiLocale === "en",
        locale: intlLocale,
      }),
      onRemove: searchBarProps.onRemoveTimeFilter,
    });
  }
  for (const type of filterTags) {
    chips.push({
      key: `type-${type}`,
      label: tTypes(type),
      onRemove: () => searchBarProps.onRemoveFilter(type),
    });
  }
  const hasFilters =
    searchHasFilters({
      filterTags,
      hexFilters,
      hueFilters,
      qualifierChips: searchBarProps.qualifierChips,
      showFavoritesOnly,
      styleFilters,
      tagFilter,
      timeFilter,
    }) || keywordChipsFilter(searchBarProps.keywordTags);
  const noteText = foundNothing
    ? searchNoteText(searchTerms, hasFilters)
    : null;

  return { applySuggestion, chips, hasFilters, noteText, suggestion };
}
