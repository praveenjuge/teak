import { PUBLIC_API_MAX_LIMIT } from "@teak/shared/service/publicApiLimits";
import {
  RELEVANCE_CANDIDATE_LIMIT,
  type RelevanceScore,
} from "@teak/shared/search/relevance";
import { type CardOrderSort, isCardOrderSort } from "@teak/shared/search/sort";
import { Effect } from "effect";
import type { InvalidCursorError, ReadError } from "../../reads/appApi";
import type { ReadContext } from "../../reads/context";
import { decodePageCursor, encodePageCursor } from "../../reads/pagination";
import { type V1Error } from "../../reads/v1/envelope";
import { loadCards } from "../../search/common";
import { ORDERED_SORT_CARD_LIMIT, orderCards } from "../../search/ordered";
import { type CardDoc } from "../finish";
import { applyQuoteFormattingToList } from "../quoteFormatting";
import {
  decodeCursor,
  invalidCursor,
  relevanceCursorRanked,
} from "./cardCursors";
import {
  normalizeCardsQueryOptions,
  resolveFolderNames,
  resolveQueryExpression,
  type SearchOptions,
  type SemanticRanking,
} from "./cardFilters";
import {
  type CardsPage,
  pinnedCards,
  scanCards,
  searchPage,
  shufflePage,
} from "./cardList";
import { type CardsQueryOptions, invalidInput } from "./cardParams";
import { MAX_QUERY_SCAN } from "./cardSearch";
import { relevanceScores } from "./cardSemantic";

// The pages of `GET /v1/cards`, one way of reading for each kind of list: a
// search, a scan of the library, shuffled, put in order, or pinned.

const MAX_SHUFFLE_READS = 4;

export interface ListArgs {
  folderId?: string;
  options: CardsQueryOptions;
  semanticRanking?: SemanticRanking;
}

const searchOptions = Effect.fnUntraced(function* (
  ctx: ReadContext,
  { folderId, options, semanticRanking }: ListArgs,
  extra: { folderIds: string[]; limit?: number; sort?: "newest" | "oldest" }
): Effect.fn.Return<SearchOptions, ReadError | V1Error> {
  const qualifiers = options.qualifiers ?? {};
  const normalized = yield* normalizeCardsQueryOptions({
    archived: options.archived,
    showTrashOnly: options.showTrashOnly,
    styleFilters: options.styleFilters,
    hueFilters: options.hueFilters,
    hexFilters: options.hexFilters,
    createdAfter: options.createdAfter,
    createdBefore: options.createdBefore,
    favorited: options.favoritesOnly ? true : undefined,
    pinned: options.pinnedOnly ? true : undefined,
    type: options.type,
    types: options.types,
    tag: options.tag,
    searchQuery: options.searchQuery,
    archivedInTrash: qualifiers.archivedInTrash,
    done: qualifiers.done,
    gone: qualifiers.gone,
    todo: qualifiers.todo,
    ocrTexts: qualifiers.ocrTexts,
    phrases: qualifiers.phrases,
    prices: qualifiers.prices,
    sites: qualifiers.sites,
    tags: qualifiers.tags,
    ...(yield* resolveQueryExpression(ctx, qualifiers.expression)),
    folderId,
    ...extra,
    sort:
      extra.sort ??
      (options.sort === "newest" || options.sort === "oldest"
        ? options.sort
        : undefined),
  });
  const { similarity, mode } = options;
  return {
    ...normalized,
    semantic:
      semanticRanking && mode !== "keyword" && !similarity
        ? { mode, ranking: semanticRanking }
        : undefined,
    similarity: similarity
      ? { similarity, ranking: semanticRanking ?? [] }
      : undefined,
  };
});

export const searchCardsPage = Effect.fnUntraced(function* (
  ctx: ReadContext,
  args: ListArgs,
  page: {
    cursor?: string;
    limit: number;
    relevance?: { scores?: RelevanceScore[] };
  }
): Effect.fn.Return<CardsPage, ReadError | V1Error> {
  const folderIds = yield* resolveFolderNames(
    ctx,
    args.options.qualifiers?.folderNames ?? []
  );
  if (!folderIds) {
    return { items: [], pageInfo: { nextCursor: null, hasMore: false } };
  }
  return yield* searchPage(
    ctx,
    yield* searchOptions(ctx, args, { folderIds, limit: page.limit }),
    {
      cursor: yield* decodeCursor(page.cursor),
      hasCursor: Boolean(page.cursor),
      relevance: page.relevance,
    }
  );
});

export const relevanceForPage = Effect.fn("v1.relevanceForPage")(function* (
  ctx: ReadContext,
  args: ListArgs,
  text: string
) {
  const answer = (value: { scores?: RelevanceScore[] }) => value;
  const pinned = yield* relevanceCursorRanked(args.options.cursor);
  if (pinned === false) {
    return answer({});
  }
  const candidates = yield* searchCardsPage(ctx, args, {
    limit: RELEVANCE_CANDIDATE_LIMIT,
    relevance: {},
  });
  const { outcome, scores } = yield* relevanceScores(ctx, {
    candidates: applyQuoteFormattingToList(candidates.items),
    text,
  });
  if (pinned === true) {
    if (!scores?.length) {
      return yield* Effect.fail(
        invalidInput(
          "Best match scores for this search have expired; start the search again"
        )
      );
    }
    return answer({ scores });
  }
  return answer(outcome === "ok" ? { scores: scores ?? [] } : {});
});

export const scannedPage = Effect.fnUntraced(function* (
  ctx: ReadContext,
  args: ListArgs
): Effect.fn.Return<CardsPage, InvalidCursorError | ReadError | V1Error> {
  const named = yield* resolveFolderNames(
    ctx,
    args.options.qualifiers?.folderNames ?? []
  );
  if (!named) {
    return { items: [], pageInfo: { hasMore: false, nextCursor: null } };
  }
  const [firstFolder, ...otherFolders] = named;
  const folderId = args.folderId ?? firstFolder;
  const options = yield* searchOptions(
    ctx,
    { ...args, folderId },
    { folderIds: args.folderId ? named : otherFolders }
  );
  const { limit } = args.options;
  const items: CardDoc[] = [];
  let cursor = args.options.cursor;
  let nextCursor: string | null = null;
  let scannedRows = 0;
  let hasMore = false;
  while (scannedRows < MAX_QUERY_SCAN) {
    const scanLimit = Math.min(
      PUBLIC_API_MAX_LIMIT,
      MAX_QUERY_SCAN - scannedRows
    );
    const scan = yield* scanCards(
      ctx,
      { ...options },
      yield* decodeCursor(cursor),
      scanLimit
    );
    const rowsRead = Math.max(0, Math.min(scanLimit, scan.scannedRows));
    scannedRows += rowsRead;
    for (const [index, card] of scan.matches.entries()) {
      if (items.length === limit) {
        hasMore = true;
        break;
      }
      items.push(card);
      nextCursor = scan.itemCursors[index] ?? null;
    }
    if (hasMore) {
      break;
    }
    cursor = scan.nextCursor ?? undefined;
    if (!cursor) {
      nextCursor = null;
      break;
    }
    if (items.length === limit) {
      nextCursor = cursor;
    }
    if (rowsRead === 0) {
      hasMore = true;
      nextCursor = cursor;
      break;
    }
  }
  if (!hasMore && scannedRows >= MAX_QUERY_SCAN && cursor) {
    hasMore = true;
    nextCursor = cursor;
  }
  return {
    items,
    pageInfo: { hasMore, nextCursor: hasMore ? nextCursor : null },
  };
});

export const shuffledPage = Effect.fnUntraced(function* (
  ctx: ReadContext,
  args: ListArgs,
  seed: number
): Effect.fn.Return<CardsPage, InvalidCursorError | ReadError | V1Error> {
  const folderIds = yield* resolveFolderNames(
    ctx,
    args.options.qualifiers?.folderNames ?? []
  );
  const items: CardDoc[] = [];
  let cursor = args.options.cursor;
  let hasMore = true;
  let wordsMatched: boolean | undefined;
  for (
    let read = 0;
    read < MAX_SHUFFLE_READS && items.length < args.options.limit && hasMore;
    read++
  ) {
    if (!folderIds) {
      hasMore = false;
      break;
    }
    const page = yield* shufflePage(
      ctx,
      yield* searchOptions(ctx, args, {
        folderIds,
        limit: args.options.limit - items.length,
        sort: "newest",
      }),
      seed,
      cursor
    );
    items.push(...page.items);
    wordsMatched ??= page.wordsMatched;
    cursor = page.pageInfo.nextCursor ?? undefined;
    hasMore = page.pageInfo.hasMore;
  }
  return {
    items,
    ...(wordsMatched === undefined ? {} : { wordsMatched }),
    pageInfo: { hasMore, nextCursor: hasMore ? (cursor ?? null) : null },
  };
});

const isOrderedPosition = (
  value: unknown
): value is { offset: number; sort: CardOrderSort } =>
  typeof value === "object" &&
  value !== null &&
  isCardOrderSort((value as { sort?: unknown }).sort) &&
  Number.isSafeInteger((value as { offset?: unknown }).offset) &&
  (value as { offset: number }).offset >= 0;

/**
 * A page of `sort=title|site|updated|opened`: every matching card (up to
 * `ORDERED_SORT_CARD_LIMIT`, newest first), put in order, then paged by
 * position. The cursor holds the sort, so it can't continue another one.
 */
export const orderedPage = Effect.fnUntraced(function* (
  ctx: ReadContext,
  args: ListArgs,
  sort: CardOrderSort,
  searches: boolean
): Effect.fn.Return<CardsPage, InvalidCursorError | ReadError | V1Error> {
  const position = yield* decodePageCursor(
    args.options.cursor,
    isOrderedPosition
  ).pipe(Effect.mapError(() => invalidCursor()));
  if (position !== null && position !== "end" && position.sort !== sort) {
    return yield* Effect.fail(invalidCursor());
  }
  let offset = 0;
  if (position === "end") {
    offset = Number.POSITIVE_INFINITY;
  } else if (position) {
    offset = position.offset;
  }
  let wordsMatched: boolean | undefined;
  const order = Effect.fnUntraced(function* (): Effect.fn.Return<
    CardDoc[],
    InvalidCursorError | ReadError | V1Error
  > {
    const found = new Map<string, CardDoc>();
    if (args.options.pinnedOnly && !searches) {
      for (const card of (yield* pinnedPage(ctx, args)).items) {
        found.set(card.id, card);
      }
    } else {
      let cursor: string | undefined;
      do {
        const pageArgs: ListArgs = {
          ...args,
          options: {
            ...args.options,
            cursor,
            limit: PUBLIC_API_MAX_LIMIT,
            sort: "newest",
          },
        };
        const read = searches
          ? yield* searchCardsPage(ctx, pageArgs, {
              cursor,
              limit: PUBLIC_API_MAX_LIMIT,
            })
          : yield* scannedPage(ctx, pageArgs);
        wordsMatched ??= read.wordsMatched;
        for (const card of read.items) {
          found.set(card.id, card);
        }
        cursor = read.pageInfo.hasMore
          ? (read.pageInfo.nextCursor ?? undefined)
          : undefined;
      } while (cursor && found.size < ORDERED_SORT_CARD_LIMIT);
    }
    return orderCards(
      [...found.values()].slice(0, ORDERED_SORT_CARD_LIMIT),
      sort
    );
  });
  const { limit } = args.options;
  const { readCache } = ctx.vault;
  let total: number;
  let items: CardDoc[];
  if (readCache && !searches && !args.options.pinnedOnly) {
    const { cursor: _cursor, limit: _limit, ...filters } = args.options;
    const ids = yield* readCache.orderedIds(
      JSON.stringify(["v1", sort, args.folderId ?? null, filters]),
      Effect.gen(function* () {
        return (yield* order()).map((card) => card.id);
      })
    );
    total = ids.length;
    items = yield* loadCards(ctx, ids.slice(offset, offset + limit));
  } else {
    const ordered = yield* order();
    total = ordered.length;
    items = ordered.slice(offset, offset + limit);
  }
  const hasMore = offset + limit < total;
  return {
    items,
    ...(wordsMatched === undefined ? {} : { wordsMatched }),
    pageInfo: {
      hasMore,
      nextCursor: hasMore
        ? encodePageCursor({ offset: offset + limit, sort })
        : null,
    },
  };
});

export const pinnedPage = Effect.fnUntraced(function* (
  ctx: ReadContext,
  args: ListArgs
): Effect.fn.Return<CardsPage, ReadError | V1Error> {
  const empty = { items: [], pageInfo: { nextCursor: null, hasMore: false } };
  if (args.options.showTrashOnly || args.options.archived === "only") {
    return empty;
  }
  const folderIds = yield* resolveFolderNames(
    ctx,
    args.options.qualifiers?.folderNames ?? []
  );
  if (!folderIds) {
    return empty;
  }
  const options = yield* searchOptions(ctx, args, { folderIds });
  return {
    items: yield* pinnedCards(ctx, { ...options, pinned: true }),
    pageInfo: { nextCursor: null, hasMore: false },
  };
});
