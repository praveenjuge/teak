import type { CardType } from "@teak/shared/constants";
import { MAX_PINNED_CARDS } from "@teak/shared/cards/pins";
import { clampPublicApiLimit } from "@teak/shared/service/publicApiLimits";
import {
  currentRelevanceScores,
  orderByRelevance,
  type RelevanceScore,
} from "@teak/shared/search/relevance";
import { shuffleBySeed, shuffleRank } from "@teak/shared/search/shuffle";
import { savedAtOf } from "@teak/shared/search/sort";
import { Effect } from "effect";
import type { Doc } from "../../documents/model";
import type { InvalidCursorError } from "../../reads/appApi";
import type { ReadContext } from "../../reads/context";
import { decodePageCursor } from "../../reads/pagination";
import type { V1Error } from "../../reads/v1/envelope";
import type { Column } from "../../schema/table";
import { flagEquals, loadCard } from "../../search/common";
import {
  folderCardRange,
  pageShuffleWalk,
  tagCardRange,
  takeRange,
} from "../../search/lists";
import type { MaybeMeaning } from "../../search/meaning";
import { type KeyedRange, pageKeyed } from "../../search/paging";
import { cards, folderCards } from "../../vault/schema";
import { and, eq, type Fragment, gte, isNull, lte } from "../../vault/sqlExpr";
import { vaultDocuments } from "../../vault/vaultSql";
import type { CardDoc } from "../finish";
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
import type { VaultDoc } from "../../writes/store";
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

// The pages of `GET /v1/cards`: a listing scanned in saved-date order, pinned cards in pin order, a search's matches, best-match order and
// a shuffle. The index ranges and their paging are app search's
// (src/backend/search/lists.ts, paging.ts), and a cursor embeds the backend's
// page cursor (`pagination.ts`).

type Ctx = Pick<ReadContext, "teakUserId" | "vault">;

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
  column: Column,
  bounds: { gte?: number; lte?: number }
): Fragment[] => [
  ...(bounds.gte === undefined ? [] : [gte(column, bounds.gte)]),
  ...(bounds.lte === undefined ? [] : [lte(column, bounds.lte)]),
];

const pageCapped = Effect.fnUntraced(function* <T extends VaultDoc>(
  ctx: Pick<ReadContext, "vault">,
  range: KeyedRange<T>,
  keep: (row: T) => boolean,
  { cap, cursor }: { cap: number; cursor: string | null }
) {
  const read = yield* pageKeyed(ctx, range, { cursor, numItems: cap });
  return { ...read, rows: read.rows.filter(keep) };
});

/**
 * `createBaseQuery`: the index range a listing reads (`where`), and what
 * is filtered out of the rows it reads there (`keep`): types and
 * favourites the index doesn't cover, and hidden cards.
 */
const cardIndexRange = (
  options: SearchOptions,
  anchor: ListAnchor | undefined
): { keep: (card: CardDoc) => boolean; where: Fragment | undefined } => {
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

const scanFolderCards = Effect.fnUntraced(function* (
  ctx: Ctx,
  options: SearchOptions & { folderId: string },
  anchor: ListAnchor | undefined,
  pageCursor: string | null,
  scanLimit: number
): Effect.fn.Return<ScanPage, InvalidCursorError> {
  const order = normalizeSort(options.sort) === "newest" ? "desc" : "asc";
  const scope = cardListScope(options.archived, options.showTrashOnly);
  const archived = scopeArchivedMatch(scope);
  const types = options.type ? [options.type] : options.types;
  const f = folderCards;
  const page = yield* pageCapped<Doc<"folderCards">>(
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
      keyOf: (row) => [row.cardSavedAt, row.creationTime, row.id],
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
        row.creationTime,
        anchor,
        order === "desc"
      )
    ) {
      continue;
    }
    const card = yield* loadCard(ctx, row.cardId);
    if (!(
      card && (yield* matchesStructuredFiltersWithText(ctx, card, options))
    )) {
      continue;
    }
    matches.push(card);
    itemCursors.push(
      encodeCursor({
        mode: "list",
        anchor: { creationTime: row.creationTime, savedAt: row.cardSavedAt },
      })
    );
  }
  return {
    itemCursors,
    matches,
    nextCursor: listCursor(anchor, page),
    scannedRows: page.rows.length,
  };
});

export const scanCards = Effect.fnUntraced(function* (
  ctx: Ctx,
  options: SearchOptions,
  cursor: ApiCursor,
  scanLimit: number
): Effect.fn.Return<ScanPage, InvalidCursorError | V1Error> {
  // A search's cursor doesn't continue a listing.
  if (cursor.mode === "match" || cursor.mode === "relevance") {
    return yield* Effect.fail(invalidCursor());
  }
  const anchor = cursor.mode === "list" ? cursor.anchor : undefined;
  const pageCursor = cursor.mode === "list" ? (cursor.page ?? null) : null;
  if (options.folderId) {
    return yield* scanFolderCards(
      ctx,
      { ...options, folderId: options.folderId },
      anchor,
      pageCursor,
      scanLimit
    );
  }
  const order = normalizeSort(options.sort) === "newest" ? "desc" : "asc";
  const { keep, where } = cardIndexRange(options, anchor);
  const page = yield* pageCapped<CardDoc>(
    ctx,
    {
      table: cards,
      where,
      columns: [cards.savedAt, cards.creationTime, cards.id],
      keyOf: (card) => [card.savedAt, card.creationTime, card.id],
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
        card.creationTime,
        anchor,
        order === "desc"
      ) ||
      !(yield* matchesStructuredFiltersWithText(ctx, card, options))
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
});

export const pinnedCards = (
  ctx: Ctx,
  options: SearchOptions
): Effect.Effect<CardDoc[]> =>
  vaultDocuments<CardDoc>(
    ctx.vault,
    cards,
    ctx.vault
      .sql`WHERE pin_position >= ${Number.NEGATIVE_INFINITY} ORDER BY pin_position, creation_time, id LIMIT ${MAX_PINNED_CARDS + 1}`
  ).pipe(
    Effect.flatMap(
      Effect.filter((card) =>
        matchesStructuredFiltersWithText(ctx, card, options)
      )
    )
  );

export interface CardsPage {
  items: MaybeMeaning[];
  pageInfo: { hasMore: boolean; nextCursor: string | null };
  /** On a search with words: whether any card holds them all. */
  wordsMatched?: boolean;
}

const page = (
  items: MaybeMeaning[],
  nextCursor: string | null,
  wordsMatched?: boolean
): CardsPage => ({
  items,
  pageInfo: { nextCursor, hasMore: nextCursor !== null },
  ...(wordsMatched === undefined ? {} : { wordsMatched }),
});

const relevancePage = Effect.fnUntraced(function* (
  ctx: Ctx,
  options: SearchOptions,
  args: {
    cursor: ApiCursor;
    hasCursor: boolean;
    limit: number;
    scores: RelevanceScore[] | undefined;
  }
): Effect.fn.Return<CardsPage, V1Error> {
  const ranked = args.scores !== undefined;
  const { cursor } = args;
  if (
    !(cursor.mode === "start" || cursor.mode === "relevance") ||
    (cursor.mode === "relevance" && cursor.ranked !== ranked)
  ) {
    return yield* Effect.fail(invalidCursor());
  }
  const result = yield* searchCardsByQuery(ctx, {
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
    return yield* Effect.fail(searchTooBroad());
  }
  return page(
    ordered.slice(offset, offset + args.limit),
    hasMore
      ? encodeCursor({ mode: "relevance", offset: offset + args.limit, ranked })
      : null,
    result.wordsMatched
  );
});

export const searchPage = Effect.fnUntraced(function* (
  ctx: Ctx,
  options: SearchOptions,
  args: {
    cursor: ApiCursor;
    hasCursor: boolean;
    relevance?: { scores?: RelevanceScore[] };
  }
): Effect.fn.Return<CardsPage, V1Error> {
  const limit = clampPublicApiLimit(options.limit);
  const sort = normalizeSort(options.sort);
  const { cursor } = args;
  if (
    cursor.mode === "list" ||
    (cursor.mode === "relevance" && !args.relevance)
  ) {
    return yield* Effect.fail(invalidCursor());
  }
  if (args.relevance && options.searchQuery) {
    return yield* relevancePage(ctx, options, {
      cursor,
      hasCursor: args.hasCursor,
      limit,
      scores: args.relevance.scores,
    });
  }
  const anchor = cursor.mode === "match" ? cursor.anchor : undefined;
  let items: MaybeMeaning[];
  let hasMore: boolean;
  let wordsMatched: boolean | undefined;
  if (options.searchQuery || options.ocrTexts || options.similarity) {
    const result = yield* searchCardsByQuery(ctx, options);
    const remaining = anchor
      ? result.cards.filter((card) => isAfterMatchAnchor(card, anchor, sort))
      : result.cards;
    items = remaining.slice(0, limit);
    hasMore = remaining.length > limit;
    wordsMatched = result.wordsMatched;
    if (!(hasMore || args.hasCursor) && result.hitScanBudget) {
      return yield* Effect.fail(searchTooBroad());
    }
  } else {
    const result = yield* searchCardsByTag(ctx, options, limit, anchor);
    items = result.cards;
    hasMore = result.hasMore;
  }
  const last = items.at(-1);
  return page(
    items,
    hasMore && last
      ? encodeCursor({ mode: "match", anchor: matchAnchorOf(last) })
      : null,
    wordsMatched
  );
});

const SHUFFLE_SET_ROWS = 2000;

const walkSegment = Effect.fnUntraced(function* (cursor: string) {
  const position = yield* decodePageCursor<{ walk?: { segment?: unknown } }>(
    cursor
  );
  const segment =
    position && position !== "end" ? position.walk?.segment : undefined;
  return typeof segment === "number" ? segment : null;
});

export const shufflePage = Effect.fnUntraced(function* (
  ctx: Ctx,
  options: SearchOptions,
  seed: number,
  rawCursor: string | undefined
): Effect.fn.Return<CardsPage, InvalidCursorError | V1Error> {
  const limit = clampPublicApiLimit(options.limit);
  const cursor = yield* decodeShuffleCursor(seed, rawCursor);
  const respond = (
    items: CardDoc[],
    next: Exclude<ShuffleApiCursor, { mode: "start" }> | null,
    wordsMatched?: boolean
  ) => page(items, next ? encodeShuffleCursor(seed, next) : null, wordsMatched);
  const afterAnchor = (ids: string[]) =>
    cursor.mode === "after"
      ? ids.filter((id) => isAfterShuffleAnchor(seed, id, cursor))
      : ids;
  const setPage = Effect.fnUntraced(function* (
    ids: readonly string[],
    loaded?: Map<string, CardDoc>,
    wordsMatched?: boolean
  ) {
    if (cursor.mode === "walk") {
      return yield* Effect.fail(invalidCursor());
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
      const card = loaded ? loaded.get(id) : yield* loadCard(ctx, id);
      if (
        card &&
        (loaded ||
          (yield* matchesStructuredFiltersWithText(ctx, card, options)))
      ) {
        items.push(card);
      }
    }
    const lastId = remaining[examined - 1];
    return respond(
      items,
      examined < remaining.length && lastId
        ? { mode: "after", rank: shuffleRank(seed, lastId), id: lastId }
        : null,
      wordsMatched
    );
  });
  const savedAt = { gte: options.createdAfter, lte: options.createdBefore };
  const scope = cardListScope(options.archived, options.showTrashOnly);
  const types = options.type ? [options.type] : options.types;
  if (options.searchQuery || options.ocrTexts || options.similarity) {
    const { cards, wordsMatched } = yield* searchCardsByQuery(ctx, options);
    return yield* setPage(
      cards.map((card) => card.id),
      new Map(cards.map((card) => [card.id, card])),
      wordsMatched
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
    return yield* setPage(
      (yield* takeRange(ctx, range, SHUFFLE_SET_ROWS)).map((row) => row.cardId)
    );
  }
  if (options.folderId) {
    const range = folderCardRange(
      { folderId: options.folderId, scope, types, savedAt },
      "desc"
    );
    return yield* setPage(
      (yield* takeRange(ctx, range, SHUFFLE_SET_ROWS)).map((row) => row.cardId)
    );
  }
  if (cursor.mode === "after") {
    return yield* Effect.fail(invalidCursor());
  }
  const segments = scopeArchivedMatch(scope) === "any" ? 4 : 2;
  const position =
    cursor.mode === "walk" ? cursor.position : { segment: 0, page: null };
  if (
    position.segment >= segments ||
    (cursor.mode === "walk" &&
      (position.page === null ||
        (yield* walkSegment(position.page)) !== position.segment))
  ) {
    return yield* Effect.fail(invalidCursor());
  }
  const result = yield* pageShuffleWalk(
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
    yield* Effect.filter(result.cards, (card) =>
      matchesStructuredFiltersWithText(ctx, card, options)
    ),
    next
      ? {
          mode: "walk",
          position: { segment: (yield* walkSegment(next)) ?? 0, page: next },
        }
      : null
  );
});
