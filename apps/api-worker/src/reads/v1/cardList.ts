import type { Doc } from "@teak/convex/_generated/dataModel";
import type { CardType } from "@teak/convex/shared/constants";
import { MAX_PINNED_CARDS } from "@teak/convex/shared/pins";
import { clampPublicApiLimit } from "@teak/convex/shared/publicApiLimits";
import {
  currentRelevanceScores,
  orderByRelevance,
  type RelevanceScore,
} from "@teak/convex/shared/search/relevance";
import { shuffleBySeed, shuffleRank } from "@teak/convex/shared/search/shuffle";
import { savedAtOf } from "@teak/convex/shared/search/sort";
import { and, asc, eq, gte, isNull, lte, type SQL } from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";
import { cards, folderCards } from "../../vault/schema";
import type { CardDoc } from "../cards/finish";
import type { ReadContext } from "../context";
import { documentsFrom } from "../documents";
import { decodePageCursor } from "../pagination";
import { flagEquals, loadCard } from "../search/common";
import {
  folderCardRange,
  pageShuffleWalk,
  tagCardRange,
  takeRange,
} from "../search/lists";
import { type KeyedRange, pageKeyed } from "../search/paging";
import {
  type ApiCursor,
  decodeShuffleCursor,
  encodeCursor,
  encodeShuffleCursor,
  invalidCursor,
  isAfterShuffleAnchor,
  type ListAnchor,
  listAnchorOf,
  matchAnchorOf,
  type ShuffleApiCursor,
} from "./cardCursors";
import { searchTooBroad } from "./cardDocuments";
import {
  cardListScope,
  isAfterMatchAnchor,
  matchesStructuredFiltersWithText,
  normalizeSort,
  normalizeTag,
  type SearchOptions,
  scopeArchivedMatch,
} from "./cardFilters";
import {
  MAX_QUERY_SCAN,
  searchCardsByQuery,
  searchCardsByTag,
} from "./cardSearch";

// The pages of `GET /v1/cards`, as `publicApi/cards.ts` and
// `publicApi/search.ts` read them on Convex: a listing scanned in saved-date
// order, pinned cards in pin order, a search's matches, best-match order and
// a shuffle. The index ranges and their paging are app search's
// (src/reads/search/lists.ts, paging.ts); where Convex's cursor embeds a
// paginate cursor, teak-api's embeds its own (`pagination.ts`).

type Ctx = Pick<ReadContext, "teakUserId" | "vault">;

/** Bounds on the saved date, narrowed to a list anchor's side. */
const anchoredBounds = (
  options: SearchOptions,
  anchor: ListAnchor | undefined
) => {
  let lower = options.createdAfter;
  let upper = options.createdBefore;
  if (anchor && normalizeSort(options.sort) === "newest") {
    upper = Math.min(upper ?? anchor.savedAt, anchor.savedAt);
  } else if (anchor) {
    lower = Math.max(lower ?? anchor.savedAt, anchor.savedAt);
  }
  return { gte: lower, lte: upper };
};

const savedBounds = (
  column: SQLiteColumn,
  bounds: { gte?: number; lte?: number }
): SQL[] => [
  ...(bounds.gte === undefined ? [] : [gte(column, bounds.gte)]),
  ...(bounds.lte === undefined ? [] : [lte(column, bounds.lte)]),
];

/**
 * Convex's `.paginate({ numItems: cap, maximumRowsRead: cap })` over an
 * index range with a `.filter()`: it reads at most `cap` rows of the range
 * and keeps the ones `keep` passes, so a page of filtered-out rows comes
 * back short, or empty, with a cursor to read on from.
 */
const pageCapped = <T>(
  ctx: Pick<ReadContext, "vault">,
  range: KeyedRange<T>,
  keep: (row: T) => boolean,
  { cap, cursor }: { cap: number; cursor: string | null }
) => {
  const read = pageKeyed(ctx, range, { cursor, numItems: cap });
  return { ...read, rows: read.rows.filter(keep) };
};

/**
 * `createBaseQuery`: the index range a listing reads (`where`), and what
 * Convex filters out of the rows it reads there (`keep`): types and
 * favourites the index doesn't cover, and hidden cards.
 */
const cardIndexRange = (
  options: SearchOptions,
  anchor: ListAnchor | undefined
): { keep: (card: CardDoc) => boolean; where: SQL | undefined } => {
  const bounds = savedBounds(cards.savedAt, anchoredBounds(options, anchor));
  const scope = cardListScope(options.archived, options.showTrashOnly);
  const archived = scopeArchivedMatch(scope);
  const visible = (card: CardDoc) =>
    options.includeHidden === true || card.isHidden !== true;
  const host = options.sites?.length === 1 ? options.sites[0] : undefined;
  if (host && (scope === "library" || scope === "archive")) {
    return {
      where: and(
        isNull(cards.isDeleted),
        flagEquals(cards.isArchived, scope === "archive" ? true : undefined),
        eq(cards.urlHost, host),
        ...bounds
      ),
      keep: visible,
    };
  }
  const types = options.type ? [options.type] : options.types;
  const ofTypes = (card: CardDoc) =>
    !types?.length || types.includes(card.type);
  const favorites = options.favorited === true;
  if (archived === "any") {
    return {
      where: and(
        flagEquals(cards.isDeleted, scope === "trash" ? true : undefined),
        ...bounds
      ),
      keep: (card) =>
        ofTypes(card) &&
        (!favorites || card.isFavorited === true) &&
        visible(card),
    };
  }
  const indexed = [
    isNull(cards.isDeleted),
    flagEquals(cards.isArchived, archived),
  ];
  if (favorites) {
    return {
      where: and(...indexed, eq(cards.isFavorited, true), ...bounds),
      keep: (card) => ofTypes(card) && visible(card),
    };
  }
  const single = types?.length === 1 ? types[0] : undefined;
  if (single) {
    return {
      where: and(...indexed, eq(cards.type, single), ...bounds),
      keep: visible,
    };
  }
  return {
    where: and(...indexed, ...bounds),
    keep: (card) => ofTypes(card) && visible(card),
  };
};

export interface ScanPage {
  itemCursors: string[];
  matches: CardDoc[];
  nextCursor: string | null;
  scannedRows: number;
}

const isAtOrBeforeAnchor = (
  savedAt: number,
  creationTime: number,
  anchor: ListAnchor | undefined,
  descending: boolean
) =>
  anchor !== undefined &&
  savedAt === anchor.savedAt &&
  (descending
    ? creationTime >= anchor.creationTime
    : creationTime <= anchor.creationTime);

const listCursor = (
  anchor: ListAnchor | undefined,
  page: { continueCursor: string; isDone: boolean }
) =>
  page.isDone
    ? null
    : encodeCursor({
        mode: "list",
        ...(anchor ? { anchor } : {}),
        page: page.continueCursor,
      });

const scanFolderCards = (
  ctx: Ctx,
  options: SearchOptions & { folderId: string },
  anchor: ListAnchor | undefined,
  pageCursor: string | null,
  scanLimit: number
): ScanPage => {
  const order = normalizeSort(options.sort) === "newest" ? "desc" : "asc";
  const scope = cardListScope(options.archived, options.showTrashOnly);
  const archived = scopeArchivedMatch(scope);
  const types = options.type ? [options.type] : options.types;
  const f = folderCards;
  const page = pageCapped<Doc<"folderCards">>(
    ctx,
    {
      table: f,
      where: and(
        eq(f.folderId, options.folderId),
        flagEquals(f.isDeleted, scope === "trash" ? true : undefined),
        ...(archived === "any" ? [] : [flagEquals(f.isArchived, archived)]),
        ...savedBounds(f.cardSavedAt, anchoredBounds(options, anchor))
      ),
      columns: [f.cardSavedAt, f.creationTime, f.id],
      keyOf: (row) => [row.cardSavedAt, row._creationTime, row._id],
      order,
    },
    (row) => !types?.length || types.includes(row.type as CardType),
    { cursor: pageCursor, cap: scanLimit }
  );
  const matches: CardDoc[] = [];
  const itemCursors: string[] = [];
  for (const row of page.rows) {
    if (
      isAtOrBeforeAnchor(
        row.cardSavedAt,
        row._creationTime,
        anchor,
        order === "desc"
      )
    ) {
      continue;
    }
    const card = loadCard(ctx, row.cardId);
    if (!(card && matchesStructuredFiltersWithText(ctx, card, options))) {
      continue;
    }
    matches.push(card);
    itemCursors.push(
      encodeCursor({
        mode: "list",
        anchor: { creationTime: row._creationTime, savedAt: row.cardSavedAt },
      })
    );
  }
  return {
    itemCursors,
    matches,
    nextCursor: listCursor(anchor, page),
    scannedRows: page.rows.length,
  };
};

/** `scanCardsWithBaseQuery`: one page of a listing's rows, filtered. */
export const scanCards = (
  ctx: Ctx,
  options: SearchOptions,
  cursor: ApiCursor,
  scanLimit: number
): ScanPage => {
  // A search's cursor doesn't continue a listing.
  if (cursor.mode === "match" || cursor.mode === "relevance") {
    throw invalidCursor();
  }
  const anchor = cursor.mode === "list" ? cursor.anchor : undefined;
  const pageCursor = cursor.mode === "list" ? (cursor.page ?? null) : null;
  if (options.folderId) {
    return scanFolderCards(
      ctx,
      { ...options, folderId: options.folderId },
      anchor,
      pageCursor,
      scanLimit
    );
  }
  const order = normalizeSort(options.sort) === "newest" ? "desc" : "asc";
  const { keep, where } = cardIndexRange(options, anchor);
  const page = pageCapped<CardDoc>(
    ctx,
    {
      table: cards,
      where,
      columns: [cards.savedAt, cards.creationTime, cards.id],
      keyOf: (card) => [card.savedAt, card._creationTime, card._id],
      order,
    },
    keep,
    { cursor: pageCursor, cap: scanLimit }
  );
  const matches: CardDoc[] = [];
  const itemCursors: string[] = [];
  for (const card of page.rows) {
    if (
      isAtOrBeforeAnchor(
        savedAtOf(card),
        card._creationTime,
        anchor,
        order === "desc"
      ) ||
      !matchesStructuredFiltersWithText(ctx, card, options)
    ) {
      continue;
    }
    matches.push(card);
    itemCursors.push(
      encodeCursor({ mode: "list", anchor: listAnchorOf(card) })
    );
  }
  return {
    itemCursors,
    matches,
    nextCursor: listCursor(anchor, page),
    scannedRows: page.rows.length,
  };
};

/** `pinnedCardsPageForUser`: pinned cards in pin order, filtered. */
export const pinnedCards = (ctx: Ctx, options: SearchOptions): CardDoc[] =>
  documentsFrom<CardDoc>(
    cards,
    ctx.vault
      .select()
      .from(cards)
      .where(gte(cards.pinPosition, Number.NEGATIVE_INFINITY))
      .orderBy(asc(cards.pinPosition), asc(cards.creationTime), asc(cards.id))
      .limit(MAX_PINNED_CARDS + 1)
      .values()
  ).filter((card) => matchesStructuredFiltersWithText(ctx, card, options));

export interface CardsPage {
  items: CardDoc[];
  pageInfo: { hasMore: boolean; nextCursor: string | null };
}

const page = (items: CardDoc[], nextCursor: string | null): CardsPage => ({
  items,
  pageInfo: { nextCursor, hasMore: nextCursor !== null },
});

/** `relevancePage`: a search in best-match order, by offset. */
const relevancePage = (
  ctx: Ctx,
  options: SearchOptions,
  args: {
    cursor: ApiCursor;
    hasCursor: boolean;
    limit: number;
    scores: RelevanceScore[] | undefined;
  }
): CardsPage => {
  const ranked = args.scores !== undefined;
  const { cursor } = args;
  if (
    !(cursor.mode === "start" || cursor.mode === "relevance") ||
    (cursor.mode === "relevance" && cursor.ranked !== ranked)
  ) {
    throw invalidCursor();
  }
  const result = searchCardsByQuery(ctx, {
    ...options,
    keepSearchOrder: true,
  });
  const found = result.cards;
  const ordered = ranked
    ? orderByRelevance(found, currentRelevanceScores(args.scores, found))
    : found;
  const offset = cursor.mode === "relevance" ? cursor.offset : 0;
  const hasMore = ordered.length > offset + args.limit;
  if (!(hasMore || args.hasCursor) && result.hitScanBudget) {
    throw searchTooBroad();
  }
  return page(
    ordered.slice(offset, offset + args.limit),
    hasMore
      ? encodeCursor({ mode: "relevance", offset: offset + args.limit, ranked })
      : null
  );
};

/** `searchCardsPageForUser`: a page of a search's or tag's matches. */
export const searchPage = (
  ctx: Ctx,
  options: SearchOptions,
  args: {
    cursor: ApiCursor;
    hasCursor: boolean;
    relevance?: { scores?: RelevanceScore[] };
  }
): CardsPage => {
  const limit = clampPublicApiLimit(options.limit);
  const sort = normalizeSort(options.sort);
  const { cursor } = args;
  if (
    cursor.mode === "list" ||
    (cursor.mode === "relevance" && !args.relevance)
  ) {
    throw invalidCursor();
  }
  if (args.relevance && options.searchQuery) {
    return relevancePage(ctx, options, {
      cursor,
      hasCursor: args.hasCursor,
      limit,
      scores: args.relevance.scores,
    });
  }
  const anchor = cursor.mode === "match" ? cursor.anchor : undefined;
  let items: CardDoc[];
  let hasMore: boolean;
  if (options.searchQuery || options.ocrTexts || options.similarity) {
    const result = searchCardsByQuery(ctx, options);
    const remaining = anchor
      ? result.cards.filter((card) => isAfterMatchAnchor(card, anchor, sort))
      : result.cards;
    items = remaining.slice(0, limit);
    hasMore = remaining.length > limit;
    if (!(hasMore || args.hasCursor) && result.hitScanBudget) {
      throw searchTooBroad();
    }
  } else {
    const result = searchCardsByTag(ctx, options, limit, anchor);
    items = result.cards;
    hasMore = result.hasMore;
  }
  const last = items.at(-1);
  return page(
    items,
    hasMore && last
      ? encodeCursor({ mode: "match", anchor: matchAnchorOf(last) })
      : null
  );
};

const SHUFFLE_SET_ROWS = 2000;

/**
 * The segment an app search walk cursor holds (src/reads/search/lists.ts),
 * or null. A page cursor teak-api didn't write throws as invalid.
 */
const walkSegment = (cursor: string): number | null => {
  const position = decodePageCursor<{ walk?: { segment?: unknown } }>(cursor);
  const segment =
    position && position !== "end" ? position.walk?.segment : undefined;
  return typeof segment === "number" ? segment : null;
};

/** `shuffleCardsPageForUser`: one read of a shuffled listing. */
export const shufflePage = (
  ctx: Ctx,
  options: SearchOptions,
  seed: number,
  rawCursor: string | undefined
): CardsPage => {
  const limit = clampPublicApiLimit(options.limit);
  const cursor = decodeShuffleCursor(seed, rawCursor);
  const respond = (
    items: CardDoc[],
    next: Exclude<ShuffleApiCursor, { mode: "start" }> | null
  ) => page(items, next ? encodeShuffleCursor(seed, next) : null);
  const afterAnchor = (ids: string[]) =>
    cursor.mode === "after"
      ? ids.filter((id) => isAfterShuffleAnchor(seed, id, cursor))
      : ids;
  /** A whole set, shuffled by the seed, read a page at a time. */
  const setPage = (ids: readonly string[], loaded?: Map<string, CardDoc>) => {
    if (cursor.mode === "walk") {
      throw invalidCursor();
    }
    const remaining = afterAnchor(
      shuffleBySeed([...new Set(ids)], seed, (id) => id)
    );
    const items: CardDoc[] = [];
    let examined = 0;
    while (
      examined < remaining.length &&
      items.length < limit &&
      (loaded || examined < MAX_QUERY_SCAN)
    ) {
      const id = remaining[examined] as string;
      examined += 1;
      const card = loaded ? loaded.get(id) : loadCard(ctx, id);
      if (
        card &&
        (loaded ||
          (card.userId === ctx.teakUserId &&
            matchesStructuredFiltersWithText(ctx, card, options)))
      ) {
        items.push(card);
      }
    }
    const lastId = remaining[examined - 1];
    return respond(
      items,
      examined < remaining.length && lastId
        ? { mode: "after", rank: shuffleRank(seed, lastId), id: lastId }
        : null
    );
  };
  const savedAt = { gte: options.createdAfter, lte: options.createdBefore };
  const scope = cardListScope(options.archived, options.showTrashOnly);
  const types = options.type ? [options.type] : options.types;
  if (options.searchQuery || options.ocrTexts || options.similarity) {
    const found = searchCardsByQuery(ctx, options).cards;
    return setPage(
      found.map((card) => card._id),
      new Map(found.map((card) => [card._id, card]))
    );
  }
  const tag = normalizeTag(options.tag);
  if (tag) {
    const range = tagCardRange(
      {
        tag,
        scope,
        types,
        favoritesOnly: options.favorited === true,
        savedAt,
      },
      "desc"
    );
    return setPage(
      takeRange(ctx, range, SHUFFLE_SET_ROWS).map((row) => row.cardId)
    );
  }
  if (options.folderId) {
    const range = folderCardRange(
      { folderId: options.folderId, scope, types, savedAt },
      "desc"
    );
    return setPage(
      takeRange(ctx, range, SHUFFLE_SET_ROWS).map((row) => row.cardId)
    );
  }
  if (cursor.mode === "after") {
    throw invalidCursor();
  }
  const segments = scopeArchivedMatch(scope) === "any" ? 4 : 2;
  const position =
    cursor.mode === "walk" ? cursor.position : { segment: 0, page: null };
  // teak-api's walk cursors always hold its own page cursor, in the segment
  // they name; one at a segment's start (`page: null`) is Convex's.
  if (
    position.segment >= segments ||
    (cursor.mode === "walk" &&
      (position.page === null ||
        walkSegment(position.page) !== position.segment))
  ) {
    throw invalidCursor();
  }
  const result = pageShuffleWalk(
    ctx,
    {
      seed,
      includeHidden: options.includeHidden,
      scope,
      favoritesOnly: options.favorited === true,
      types,
      savedAt,
    },
    position.page,
    limit
  );
  const next = result.continueCursor;
  return respond(
    result.cards.filter((card) =>
      matchesStructuredFiltersWithText(ctx, card, options)
    ),
    next
      ? {
          mode: "walk",
          position: { segment: walkSegment(next) ?? 0, page: next },
        }
      : null
  );
};
