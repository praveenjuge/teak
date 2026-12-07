import {
  combineSearchQueries,
  filterLocalCards,
  parseSearchQuery,
} from "@teak/shared";
import { useMemo, useState } from "react";
import type { ClientCard } from "@/lib/cardTypes";
import { relatedOnlyCardIds } from "../lib/relatedResults";
import type { UseCardsSearchControllerResult } from "./useCardsSearchController";

/**
 * The cards a search shows. `cards` is the server's answer for the URL's
 * search, or, while that loads, the answer before it (`isPlaceholderData`).
 * Either way they go through the search box's own checks, so words still
 * being typed narrow the grid at once.
 */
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
  // A smart folder's own query narrows the list even before anything is
  // typed, so its results go through the same checks a search's do: the
  // server's word index matches any word, and only these checks keep the
  // cards that hold every one.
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

  // Cards found only by meaning. Only the current answer says so: an older
  // one's mark is for another search.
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
    /** Cards that hold the search's words, out of the ones shown or hidden. */
    exactCount: matchedCards.length - relatedCount,
    relatedCount,
    setShowRelated,
    showRelated,
  };
}
