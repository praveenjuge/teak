import { parseSearchQuery, type SearchExpression } from "@teak/shared";
import type { V1Page } from "./appQueries";
import { APP_QUERY_ROOT } from "./appQueryClient";
import type { AppStore, InfiniteData } from "./appStore";
import type { ClientCard } from "./cardTypes";
import { buildSearchVocabulary, suggestSearchSpelling } from "./didYouMean";

/** What a search that found nothing can offer instead. */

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

/** The search someone may have meant, from the tags, folders and cards seen so far. */
export const spellingFor = (
  searchTerms: string,
  store: AppStore,
  names: { folders?: readonly string[]; tags?: readonly { name: string }[] }
): string | null =>
  suggestSearchSpelling(
    searchTerms,
    buildSearchVocabulary([
      ...(names.tags ?? []).map(({ name }) => name),
      ...(names.folders ?? []),
      ...seenCards(store).map((card) => card.metadataTitle ?? card.content),
    ])
  );
