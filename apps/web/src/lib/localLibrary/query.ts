import {
  type CardListSort,
  type CardOrderSort,
  combineSearchQueries,
  compareCardsByOrder,
  expressionFolderNames,
  expressionHasWords,
  expressionReadsImageText,
  filterLocalCards,
  isCardOrderSort,
  type ParsedSearchQuery,
  parseSearchQuery,
} from "@teak/shared";
import { cardSiteHost } from "@teak/shared/utils/urlHost";
import type { ClientCard } from "../cardTypes";
import type { LibraryQuery } from "../librarySearch";
import type { BroughtCards } from "./reader";

// What the local card library answers, and how: the same filters and
// search grammar as `GET /v1/cards/library` (`filterLocalCards` in
// packages/shared), run on the cards kept in the browser.

/** `GET /v1/cards/library`'s query as a read's key holds it. */
export type LocalLibraryQuery = LibraryQuery & { gridPreview?: boolean };

const GRID_EXCERPT_LENGTH = 1200;

// Fields a grid tile never shows, which the server leaves out of grid pages
// too (`gridPreviewOf` in the backend's cardLibrary.ts). The open card
// reads the whole card.
const LEFT_OUT = [
  "aiTranscript",
  "article",
  "backlinks",
  "backlinksTruncated",
  "detailUrl",
  "filePreview",
  "linkFacts",
  "links",
  "linksTruncated",
  "notes",
] as const;

/** A card from the changes feed in the grid's shape: what the copy keeps. */
export const gridCardOf = (card: ClientCard): ClientCard => {
  const leftOut = new Set<string>(LEFT_OUT);
  if (card.type === "image") {
    // Grid pages send an image's renditions, not its original file.
    leftOut.add("fileUrl");
  }
  const tile: Record<string, unknown> = Object.fromEntries(
    Object.entries(card).filter(([key]) => !leftOut.has(key))
  );
  const content = card.content;
  if (typeof content === "string" && content.length > GRID_EXCERPT_LENGTH) {
    const finalUnit = content.charCodeAt(GRID_EXCERPT_LENGTH - 1);
    const endsInSurrogate = finalUnit >= 0xd8_00 && finalUnit <= 0xdb_ff;
    tile.content = content.slice(
      0,
      GRID_EXCERPT_LENGTH - Number(endsInSurrogate)
    );
    tile.contentIsExcerpt = true;
  }
  return tile as ClientCard;
};

/**
 * What the cards of a live change do to the copy: the ones to keep, and the
 * held ones to drop (in Trash or deleted). A card older than the one held
 * changes nothing.
 */
export const broughtChanges = (
  held: (id: string) => ClientCard | undefined,
  brought: BroughtCards
): { gone: string[]; items: ClientCard[] } => {
  const gone: string[] = [];
  const items: ClientCard[] = [];
  for (const [id, card] of brought) {
    const was = held(id);
    if (card && was && card.updatedAt < was.updatedAt) {
      continue;
    }
    if (card && !card.isDeleted) {
      items.push(card);
    } else if (was) {
      gone.push(id);
    }
  }
  return { gone, items };
};

const LOCAL_SORTS: ReadonlySet<CardListSort> = new Set<CardListSort>([
  "newest",
  "oldest",
  // Without words to score, Best match is newest first.
  "relevance",
  "title",
  "site",
  "updated",
]);

/** The search a read runs: a smart folder's query and the typed words. */
const searchOf = (query: LocalLibraryQuery): string | null =>
  query.folderQuery === undefined
    ? (query.q ?? "")
    : combineSearchQueries(query.folderQuery, query.q ?? "");

const needsServer = (parsed: ParsedSearchQuery): boolean =>
  Boolean(parsed.similarity) ||
  parsed.pinned ||
  parsed.folders.length > 0 ||
  parsed.ocrTexts.length > 0 ||
  (parsed.expression !== undefined &&
    (expressionFolderNames(parsed.expression).length > 0 ||
      expressionReadsImageText(parsed.expression)));

const hasWords = (parsed: ParsedSearchQuery): boolean =>
  parsed.terms.length > 0 ||
  parsed.phrases.length > 0 ||
  (parsed.expression !== undefined && expressionHasWords(parsed.expression));

export type LocalAnswer =
  /** The copy answers it whole, as the server would. */
  | "whole"
  /** Words to search: the copy's matches show while the server's load. */
  | "first"
  /** Only the server can answer it (Trash, meaning, open times, …). */
  | "server";

/** How much of a library read the local copy can answer. */
export const localAnswer = (query: LocalLibraryQuery): LocalAnswer => {
  if (
    query.trashed ||
    query.mode === "semantic" ||
    query.shuffleSeed !== undefined ||
    query.sort === "shuffle" ||
    query.sort === "opened"
  ) {
    return "server";
  }
  const search = searchOf(query);
  if (search === null) {
    return "whole";
  }
  const parsed = parseSearchQuery(search);
  if (needsServer(parsed)) {
    return "server";
  }
  if (hasWords(parsed)) {
    // Best match orders by the server's scores; the copy's matches still
    // show, newest first, until they come.
    return "first";
  }
  return query.cachedRelevance || !LOCAL_SORTS.has(query.sort ?? "newest")
    ? "server"
    : "whole";
};

const byNewest = (left: ClientCard, right: ClientCard): number =>
  (right.savedAt ?? right.createdAt) - (left.savedAt ?? left.createdAt) ||
  right.createdAt - left.createdAt ||
  Number(left.id < right.id) - Number(left.id > right.id);

const orderedOf = (card: ClientCard) => ({
  creationTime: card.createdAt,
  id: card.id,
  createdAt: card.createdAt,
  savedAt: card.savedAt ?? card.createdAt,
  title: card.title,
  updatedAt: card.updatedAt,
  urlHost: cardSiteHost(card) ?? undefined,
});

const sortCards = (cards: ClientCard[], sort: CardListSort): ClientCard[] => {
  if (isCardOrderSort(sort)) {
    const keyed = cards.map((card) => ({ card, order: orderedOf(card) }));
    keyed.sort((left, right) =>
      compareCardsByOrder(left.order, right.order, sort as CardOrderSort)
    );
    return keyed.map(({ card }) => card);
  }
  const sorted = [...cards].sort(byNewest);
  return sort === "oldest" ? sorted.reverse() : sorted;
};

/** Every card a library read lists, in its order, from the local copy. */
export const matchLocal = (
  cards: readonly ClientCard[],
  query: LocalLibraryQuery
): ClientCard[] => {
  const search = searchOf(query);
  if (search === null) {
    return [];
  }
  const inFolder =
    query.folder && query.folderQuery === undefined
      ? cards.filter((card) =>
          (card.folderIds ?? []).includes(query.folder as never)
        )
      : cards;
  const shown = query.excludePinned
    ? inFolder.filter((card) => card.isPinned !== true)
    : inFolder;
  const matched = filterLocalCards([...shown], {
    createdAtRange:
      query.savedFrom === undefined && query.savedTo === undefined
        ? undefined
        : {
            start: query.savedFrom ?? 0,
            end: query.savedTo ?? Number.MAX_SAFE_INTEGER,
          },
    favoritesOnly: query.favorited === true,
    hexFilters: query.hex ? [...query.hex] : undefined,
    hueFilters: query.hue ? [...query.hue] : undefined,
    searchTerms: search,
    showArchivedOnly: query.archived === "only",
    // Order below: filterLocalCards would sort by saved date only.
    sort: "title",
    styleFilters: query.style ? [...query.style] : undefined,
    tag: query.tag,
    types: query.type ? ([...query.type] as ClientCard["type"][]) : undefined,
  });
  return sortCards(matched, query.sort ?? "newest");
};

export const LOCAL_CURSOR_PREFIX = "local:";

export const localCursor = (offset: number) =>
  `${LOCAL_CURSOR_PREFIX}${offset}`;

/** A page's offset from its cursor, or undefined for a server's cursor. */
export const localOffset = (cursor: string | null): number | undefined => {
  if (cursor === null) {
    return 0;
  }
  if (!cursor.startsWith(LOCAL_CURSOR_PREFIX)) {
    return;
  }
  const offset = Number(cursor.slice(LOCAL_CURSOR_PREFIX.length));
  return Number.isSafeInteger(offset) && offset >= 0 ? offset : undefined;
};

/** One page of `matched` as `GET /v1/cards/library` answers it. */
export const pageOf = (
  matched: readonly ClientCard[],
  offset: number,
  limit: number
) => {
  const end = offset + limit;
  const hasMore = end < matched.length;
  return {
    items: matched.slice(offset, end),
    pageInfo: { hasMore, nextCursor: hasMore ? localCursor(end) : null },
  };
};

const sameFile = (kept: string, next: string) => {
  if (kept === next || !URL.canParse(kept) || !URL.canParse(next)) {
    return false;
  }
  const a = new URL(kept);
  const b = new URL(next);
  return a.origin === b.origin && a.pathname === b.pathname;
};

/**
 * `next` with the links of `kept` wherever only their signature changed, and
 * whether any were kept: a card read again for a favorite or a tag keeps
 * the image links its tile already loaded, so the image isn't fetched again.
 */
export const keepSignedLinks = <T>(
  kept: T,
  next: T,
  depth = 0
): { value: T; keptAny: boolean } => {
  if (typeof kept === "string" && typeof next === "string") {
    return sameFile(kept, next)
      ? { value: kept, keptAny: true }
      : { value: next, keptAny: false };
  }
  if (
    depth > 4 ||
    !kept ||
    !next ||
    typeof kept !== "object" ||
    typeof next !== "object" ||
    Array.isArray(kept) !== Array.isArray(next)
  ) {
    return { value: next, keptAny: false };
  }
  let keptAny = false;
  const from = kept as Record<string, unknown>;
  const merge = (key: string, value: unknown) => {
    const merged = keepSignedLinks(from[key], value, depth + 1);
    keptAny ||= merged.keptAny;
    return merged.value;
  };
  const value = Array.isArray(next)
    ? next.map((item, index) => merge(String(index), item))
    : Object.fromEntries(
        Object.entries(next as Record<string, unknown>).map(([key, item]) => [
          key,
          merge(key, item),
        ])
      );
  return { value: value as T, keptAny };
};
