import {
  CARD_LIST_INCLUDES,
  type CardListInclude,
} from "@teak/shared/publicApiContract";
import { LibrarySearch } from "@teak/shared/publicApiSchemas/cardHelpers";
import { parseSearchQuery } from "@teak/shared/search/qualifiers";
import type { z } from "zod";
import {
  type SearchCardsPaginatedArgs,
  searchCardsPaginatedArgs,
  searchCardsPaginatedHandler,
} from "../../reads/search/paginated";
import { pageArgs, parseInput } from "../../reads/v1/appBacked";
import type { V1Reads } from "../../reads/v1/envelope";
import { v1Json } from "../../reads/v1/envelope";
import { attachGridFileUrls, type CardDoc } from "../finish";
import { serializeListCard } from "./cardSerialize";
import { matchHighlights } from "./highlightMatches";

// The library grid on `/v1` (`listLibraryCards`): the same search, paging
// and grid-sized images as the app's `searchCardsPaginated`, with each card
// in the public list shape. Meaning search and Best match run beside it as
// writes (`requestLibraryMeaning`, `requestLibraryRelevance`), so the
// grid's words show at once and the meaning matches join on the next read.

type LibrarySearchInput = z.infer<typeof LibrarySearch>;

const ALL_INCLUDES = new Set<CardListInclude>(CARD_LIST_INCLUDES);

/** The grid's search in the app search's own arguments. */
export const libraryAppArgs = (
  search: LibrarySearchInput
): Omit<SearchCardsPaginatedArgs, "paginationOpts"> => ({
  ...(search.q === undefined ? {} : { searchQuery: search.q }),
  ...(search.type ? { types: search.type } : {}),
  ...(search.favorited ? { favoritesOnly: true } : {}),
  ...(search.trashed ? { showTrashOnly: true } : {}),
  ...(search.archived === "only" ? { showArchivedOnly: true } : {}),
  ...(search.style ? { styleFilters: search.style } : {}),
  ...(search.hue ? { hueFilters: search.hue } : {}),
  ...(search.hex ? { hexFilters: search.hex } : {}),
  ...(search.savedFrom !== undefined || search.savedTo !== undefined
    ? {
        createdAtRange: {
          start: search.savedFrom ?? 0,
          end: search.savedTo ?? Number.MAX_SAFE_INTEGER,
        },
      }
    : {}),
  ...(search.sort ? { sort: search.sort } : {}),
  ...(search.shuffleSeed === undefined
    ? {}
    : { shuffleSeed: search.shuffleSeed }),
  ...(search.folder ? { folderId: search.folder } : {}),
  ...(search.folderQuery === undefined
    ? {}
    : { folderQuery: search.folderQuery }),
  ...(search.tag === undefined ? {} : { tag: search.tag }),
  ...(search.mode ? { mode: search.mode } : {}),
  ...(search.excludePinned ? { excludePinned: true } : {}),
});

const FLAGS: Record<string, boolean> = { true: true, false: false };

/** `true` or `false`; anything else is left for zod to refuse. */
const flag = (query: URLSearchParams, name: string) => {
  const value = query.get(name);
  return value === null ? undefined : (FLAGS[value] ?? value);
};

const number = (query: URLSearchParams, name: string) => {
  const value = query.get(name);
  return value === null || value === "" ? undefined : Number(value);
};

const list = (query: URLSearchParams, name: string) => {
  const values = query.getAll(name);
  return values.length > 0 ? values : undefined;
};

const text = (query: URLSearchParams, name: string) =>
  query.get(name) ?? undefined;

/** The query string as a `LibrarySearch`, left for zod to check. */
const searchFromQuery = (query: URLSearchParams) => {
  const fields: Record<string, unknown> = {
    q: text(query, "q"),
    type: list(query, "type"),
    favorited: flag(query, "favorited"),
    trashed: flag(query, "trashed"),
    archived: text(query, "archived"),
    style: list(query, "style"),
    hue: list(query, "hue"),
    hex: list(query, "hex"),
    savedFrom: number(query, "savedFrom"),
    savedTo: number(query, "savedTo"),
    sort: text(query, "sort"),
    shuffleSeed: number(query, "shuffleSeed"),
    folder: text(query, "folder"),
    folderQuery: text(query, "folderQuery"),
    tag: text(query, "tag"),
    mode: text(query, "mode"),
    excludePinned: flag(query, "excludePinned"),
  };
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined)
  );
};

export const CARD_LIBRARY_V1_READS: V1Reads = {
  listLibraryCards: async (ctx, call) => {
    const search = parseInput(LibrarySearch, searchFromQuery(call.query));
    const args = parseInput(searchCardsPaginatedArgs, {
      ...libraryAppArgs(search),
      ...pageArgs(call.query),
      ...(flag(call.query, "cachedRelevance") === true
        ? { useRelevanceScores: true }
        : {}),
    });
    const page = await searchCardsPaginatedHandler(
      ctx,
      args,
      attachGridFileUrls
    );
    const parsed = parseSearchQuery(search.q ?? "");
    const highlightMatches = matchHighlights(
      ctx,
      page.page as unknown as CardDoc[],
      [parsed.text, ...parsed.phrases]
    );
    return v1Json(200, {
      items: page.page.map((card) => {
        const listed = serializeListCard(ctx.env, card, call.url, ALL_INCLUDES);
        const highlightMatch = highlightMatches.get(card._id);
        return highlightMatch ? { ...listed, highlightMatch } : listed;
      }),
      pageInfo: {
        hasMore: !page.isDone,
        nextCursor: page.isDone ? null : page.continueCursor,
      },
    });
  },
};
