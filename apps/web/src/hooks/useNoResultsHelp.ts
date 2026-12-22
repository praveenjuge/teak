import { useIntlLocale, useTranslations, useUiLocale } from "@teak/i18n/react";
import { useCallback, useMemo } from "react";
import { describeKeywordChip } from "@/components/search/searchSuggestions";
import { skipToken, useAppStore, useQuery } from "@/lib/appStore";
import {
  keywordChipsFilter,
  searchHasFilters,
  searchNoteText,
  spellingFor,
} from "@/lib/noResults";
import { tagQueries } from "@/lib/queries/tags";
import { timeFilterLabel } from "../lib/timeFilterLabel";
import type { UseCardsSearchControllerResult } from "./useCardsSearchController";

interface RemovableSearchChip {
  key: string;
  label: string;
  onRemove: () => void;
}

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
    return spellingFor(searchTerms, queryClient, {
      folders: folderNames,
      tags: tagSummary?.items,
    });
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
