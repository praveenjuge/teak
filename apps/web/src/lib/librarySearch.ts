import type { V1QueryParams } from "@teak/api/operations";
import type { CardsSearchQueryArgs } from "./cardsSearchState";

/**
 * What a library read asks for, in the screens' own words: the search box,
 * filters and view (`CardsSearchQueryArgs`), plus what the grid adds.
 */
export interface LibraryArgs extends Omit<CardsSearchQueryArgs, "sort"> {
  /** Leave out pinned cards, which the strip above the grid shows. */
  excludePinned?: boolean;
  mode?: "hybrid" | "keyword" | "semantic";
  /** Read again after an error, instead of the failed cache entry. */
  retryKey?: string;
  sort?: CardsSearchQueryArgs["sort"] | "newest";
  /** Order by Best match scores already found (`requestLibraryRelevance`). */
  useRelevanceScores?: boolean;
}

/** `GET /v1/cards/library`'s query, without the page's `limit` and `cursor`. */
export type LibraryQuery = Omit<
  NonNullable<V1QueryParams<"listLibraryCards">>,
  "cursor" | "limit"
>;

/** The search box, filters and view as `/v1`'s library search names them. */
export const libraryQuery = (args: LibraryArgs): LibraryQuery => {
  const query: LibraryQuery = {};
  if (args.searchQuery !== undefined) {
    query.q = args.searchQuery;
  }
  if (args.types?.length) {
    query.type = args.types;
  }
  if (args.favoritesOnly) {
    query.favorited = true;
  }
  if (args.showTrashOnly) {
    query.trashed = true;
  }
  if (args.showArchivedOnly) {
    query.archived = "only";
  }
  if (args.styleFilters?.length) {
    query.style = args.styleFilters;
  }
  if (args.hueFilters?.length) {
    query.hue = args.hueFilters;
  }
  if (args.hexFilters?.length) {
    query.hex = args.hexFilters;
  }
  if (args.createdAtRange) {
    query.savedFrom = args.createdAtRange.start;
    query.savedTo = args.createdAtRange.end;
  }
  if (args.sort) {
    query.sort = args.sort;
  }
  if (args.shuffleSeed !== undefined) {
    query.shuffleSeed = args.shuffleSeed;
  }
  if (args.folderId) {
    query.folder = args.folderId;
  }
  if (args.folderQuery !== undefined) {
    query.folderQuery = args.folderQuery;
  }
  if (args.tag !== undefined) {
    query.tag = args.tag;
  }
  if (args.mode) {
    query.mode = args.mode;
  }
  if (args.excludePinned) {
    query.excludePinned = true;
  }
  if (args.useRelevanceScores) {
    query.cachedRelevance = true;
  }
  return query;
};

/** A library read's input as its cache key holds it. */
export const libraryInput = (args: LibraryArgs) => ({
  query: {
    ...libraryQuery(args),
    ...(args.searchQuery || args.folderQuery ? {} : { gridPreview: true }),
  },
  ...(args.retryKey ? { retryKey: args.retryKey } : {}),
});
