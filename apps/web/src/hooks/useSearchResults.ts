import {
  combineSearchQueries,
  filterLocalCards,
  parseSearchQuery,
} from "@teak/shared";
import { useMemo, useState } from "react";
import type { ClientCard } from "@/lib/cardTypes";
import { relatedOnlyCardIds } from "../lib/relatedResults";
import type { UseCardsSearchControllerResult } from "./useCardsSearchController";

export function useSearchResults(
  controller: UseCardsSearchControllerResult,
  cards: ClientCard[],
  { isPlaceholderData }: { isPlaceholderData: boolean }
) {
  const { folderQuery, hasActiveSearch, isSearchPending, searchState, sort } =
    controller;
  const searchTerms = controller.searchTerms;
  const filterTerms = useMemo(
    () =>
      folderQuery === undefined
        ? searchTerms
        : combineSearchQueries(folderQuery, searchTerms),
    [folderQuery, searchTerms]
  );
  const filtersResults =
    hasActiveSearch ||
    (folderQuery !== undefined &&
      parseSearchQuery(folderQuery).canonical !== "");
  // The answer is for exactly these words, so the server's own text match
  // stands: OCR text and the like the card in the list doesn't carry.
  const isCurrent = !(isPlaceholderData || isSearchPending);

  const filterOptions = useMemo(
    () =>
      filterTerms === null
        ? null
        : {
            searchTerms: filterTerms,
            textMatchedByServer: isCurrent,
            types: searchState.filterTags,
            styleFilters: searchState.styleFilters,
            hueFilters: searchState.hueFilters,
            hexFilters: searchState.hexFilters,
            favoritesOnly: searchState.showFavoritesOnly,
            showTrashOnly: searchState.showTrashOnly,
            showArchivedOnly: searchState.showArchivedOnly,
            createdAtRange: searchState.timeFilter?.range,
            sort,
            tag: searchState.tagFilter,
          },
    [filterTerms, isCurrent, searchState, sort]
  );

  const matchedCards = useMemo(() => {
    if (!filtersResults) {
      return cards;
    }
    return filterOptions === null ? [] : filterLocalCards(cards, filterOptions);
  }, [cards, filterOptions, filtersResults]);

  const relatedIds = useMemo(
    () =>
      filtersResults && isCurrent && filterOptions
        ? relatedOnlyCardIds(matchedCards, filterOptions)
        : new Set<string>(),
    [filterOptions, filtersResults, isCurrent, matchedCards]
  );
  const [showRelated, setShowRelated] = useState(true);
  const relatedCount = useMemo(
    () => matchedCards.filter((card) => relatedIds.has(card.id)).length,
    [matchedCards, relatedIds]
  );
  const displayCards = useMemo(
    () =>
      showRelated || relatedCount === 0
        ? matchedCards
        : matchedCards.filter((card) => !relatedIds.has(card.id)),
    [matchedCards, relatedCount, relatedIds, showRelated]
  );

  return {
    displayCards,
    exactCount: matchedCards.length - relatedCount,
    relatedCount,
    setShowRelated,
    showRelated,
  };
}
