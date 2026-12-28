import { SEARCH_MODES } from "@teak/api/contract";
import { cardTypes } from "@teak/shared/constants";
import {
  clampPageSize,
  clampSearchOffset,
  resolveQuickSearchCommand,
  SEARCH_MAX_PAGE_SIZE,
} from "@teak/shared/search/constants";
import {
  hasSearchQualifiers,
  parseSearchQuery,
} from "@teak/shared/search/qualifiers";
import { similarityRequest } from "@teak/shared/search/semantic";
import { isShuffleSeed, shuffleBySeed } from "@teak/shared/search/shuffle";
import {
  CARD_LIST_SORTS,
  type CardListSort,
  type CardOrderSort,
  compareCardsBySavedAt,
  isCardOrderSort,
  normalizeCardListSort,
} from "@teak/shared/search/sort";
import { matchesVisualFilters } from "@teak/shared/search/visualFilters";
import { Effect, Schema } from "effect";
import type { FilesNotConfigured } from "../cards/fileUrls";
import {
  type AttachCardUrls,
  type CardDoc,
  type CardWithUrls,
  finishedCards,
} from "../cards/finish";
import { keepVisible } from "../cards/list";
import {
  DocumentId,
  InvalidCursorError,
  paginationOpts,
  type ReadError,
} from "../reads/appApi";
import type { ReadContext } from "../reads/context";
import { decodePageCursor } from "../reads/pagination";
import { cachedSemanticRanking } from "./caches";
import {
  cardListScope,
  cardSavedAt,
  ensureValidRange,
  isSavedAtInRange,
  loadCard,
  loadCards,
} from "./common";
import {
  applyCardLevelFilters,
  normalizeVisualFilterArgs,
  visualFilterTypes,
} from "./filters";
import { offsetCursor, type SearchPage, searchPage } from "./keywordPage";
import {
  cardListRange,
  folderCardRange,
  hostCardListRange,
  pageShuffleWalk,
  type ShuffleWalkOptions,
  tagCardRange,
  takeRange,
} from "./lists";
import type { MaybeMeaning } from "./meaning";
import { ORDERED_SORT_CARD_LIMIT, orderCards } from "./ordered";
import { pageKeyed } from "./paging";
import {
  expandFolderSearch,
  expressionTextReader,
  quickCommandList,
  resolveSearch,
} from "./planner";
import { loadSimilarCards } from "./similar";

// `cards:searchCardsPaginated` and the mobile summaries built on it: one
// handler that lists,
// filters, searches by keyword and by meaning, and shuffles, a page at a
// time. Ranked searches page by offset into their ordered matches; lists
// page through an index range. There is no per-page row budget, so a
// filtered page is never cut short by one.

export const createdAtRange = Schema.Struct({
  start: Schema.Finite,
  end: Schema.Finite,
});

export const searchCardsPaginatedArgs = Schema.Struct({
  paginationOpts,
  searchQuery: Schema.optional(Schema.String),
  types: Schema.mutable(Schema.Array(Schema.Literals(cardTypes))).pipe(
    Schema.optional
  ),
  favoritesOnly: Schema.optional(Schema.Boolean),
  showTrashOnly: Schema.optional(Schema.Boolean),
  showArchivedOnly: Schema.optional(Schema.Boolean),
  styleFilters: Schema.mutable(Schema.Array(Schema.String)).pipe(
    Schema.optional
  ),
  hueFilters: Schema.mutable(Schema.Array(Schema.String)).pipe(Schema.optional),
  hexFilters: Schema.mutable(Schema.Array(Schema.String)).pipe(Schema.optional),
  createdAtRange: createdAtRange.pipe(Schema.optional),
  sort: Schema.Literals(CARD_LIST_SORTS).pipe(Schema.optional),
  shuffleSeed: Schema.optional(Schema.Finite),
  folderId: Schema.optional(DocumentId),
  folderQuery: Schema.optional(Schema.String),
  tag: Schema.optional(Schema.String),
  mode: Schema.Literals(SEARCH_MODES).pipe(Schema.optional),
  useRelevanceScores: Schema.optional(Schema.Boolean),
  excludePinned: Schema.optional(Schema.Boolean),
  retryKey: Schema.optional(Schema.String),
});

export type SearchCardsPaginatedArgs = typeof searchCardsPaginatedArgs.Type;

/** Why a search has no page: a refused argument, a bad cursor, no file signing. */
export type SearchFailure = FilesNotConfigured | InvalidCursorError | ReadError;

const FOLDER_FILTER_SCAN_BATCH = 200;
const SHUFFLE_ROW_LIMIT = 2000;

const emptyPage = (): SearchPage => ({
  page: [],
  isDone: true,
  continueCursor: null,
});

const decodeOffset = Effect.fnUntraced(function* (
  cursor: string | null
): Effect.fn.Return<number, InvalidCursorError> {
  const position = yield* decodePageCursor<{ offset?: unknown }>(cursor);
  if (position === null) {
    return 0;
  }
  if (position === "end") {
    return Number.MAX_SAFE_INTEGER;
  }
  const { offset } = position;
  if (typeof offset !== "number" || !Number.isFinite(offset) || offset < 0) {
    return yield* Effect.fail(new InvalidCursorError());
  }
  return Math.floor(offset);
});

/** Cards as finished, without signed URLs: the ordered sorts sign only their page. */
export const unsigned: AttachCardUrls = (_env, cards) =>
  Effect.succeed(cards as CardWithUrls[]);

const orderedSearchPage = Effect.fnUntraced(function* (
  ctx: ReadContext,
  args: SearchCardsPaginatedArgs,
  sort: CardOrderSort,
  attach: AttachCardUrls
) {
  const offset = yield* decodeOffset(args.paginationOpts.cursor);
  let wordsMatched: boolean | undefined;
  const ordered = Effect.gen(function* () {
    const found = new Map<string, CardWithUrls>();
    let cursor: string | null = null;
    do {
      const read: SearchPage = yield* searchPaginated(
        ctx,
        {
          ...args,
          sort: "newest",
          paginationOpts: { cursor, numItems: SEARCH_MAX_PAGE_SIZE },
        },
        unsigned
      );
      wordsMatched ??= read.wordsMatched;
      for (const card of read.page) {
        found.set(card._id, card);
      }
      cursor = read.isDone ? null : read.continueCursor;
    } while (cursor && found.size < ORDERED_SORT_CARD_LIMIT);
    return orderCards(
      [...found.values()].slice(0, ORDERED_SORT_CARD_LIMIT) as CardDoc[],
      sort
    );
  });
  const numItems = clampPageSize(args.paginationOpts.numItems);
  const { readCache } = ctx.vault;
  let total: number;
  let pageCards: CardWithUrls[];
  if (readCache && isCacheableOrdering(args)) {
    const ids = yield* readCache.orderedIds(
      orderingKey(ctx, args, sort),
      Effect.map(ordered, (cards) => cards.map((card) => card._id))
    );
    total = ids.length;
    pageCards = yield* finishedCards(
      ctx,
      yield* loadCards(ctx, ids.slice(offset, offset + numItems)),
      attach
    );
  } else {
    const cards = yield* ordered;
    total = cards.length;
    pageCards = yield* attach(ctx.env, cards.slice(offset, offset + numItems));
  }
  const isDone = total <= offset + numItems;
  const answer: SearchPage = {
    page: pageCards,
    ...(wordsMatched === undefined ? {} : { wordsMatched }),
    isDone,
    continueCursor: offsetCursor(isDone, offset + numItems),
  };
  return answer;
});

/**
 * An ordering read only from the vault: no words to search, which may rank
 * by meaning through Vectorize, and no smart folder query.
 */
const isCacheableOrdering = (args: SearchCardsPaginatedArgs) =>
  !(args.searchQuery?.trim() || args.folderQuery?.trim());

const orderingKey = (
  ctx: ReadContext,
  args: SearchCardsPaginatedArgs,
  sort: CardOrderSort
) => {
  const {
    paginationOpts: _page,
    retryKey: _retry,
    useRelevanceScores: _relevance,
    ...filters
  } = args;
  return JSON.stringify(["app", ctx.teakUserId ?? null, sort, filters]);
};

export const searchPaginated: (
  ctx: ReadContext,
  args: SearchCardsPaginatedArgs,
  attach: AttachCardUrls
) => Effect.Effect<SearchPage, SearchFailure> = Effect.fn(
  "search.searchPaginated"
)(function* (
  ctx: ReadContext,
  args: SearchCardsPaginatedArgs,
  attach: AttachCardUrls
) {
  if (isCardOrderSort(args.sort)) {
    return yield* orderedSearchPage(ctx, args, args.sort, attach);
  }
  const userId = ctx.teakUserId;
  if (!userId) {
    return emptyPage();
  }
  const { showTrashOnly, createdAtRange: range } = args;
  const sort: CardListSort = normalizeCardListSort(args.sort);
  const order = sort === "oldest" ? "asc" : "desc";
  const view = yield* expandFolderSearch(
    ctx,
    args.folderId,
    args.searchQuery ?? "",
    args.folderQuery
  );
  if (!view) {
    return emptyPage();
  }
  const parsed = parseSearchQuery(view.searchQuery);
  const resolved = yield* resolveSearch(ctx, parsed, {
    archived: args.showArchivedOnly ? "only" : "exclude",
    favoritesOnly: args.favoritesOnly,
    folderId: view.folderId,
    tag: args.tag,
    trash: showTrashOnly,
    types: args.types,
  });
  if (!resolved) {
    return emptyPage();
  }
  const { archived, types, sites, includeHidden } = resolved;
  const scope = cardListScope(archived, showTrashOnly);
  const finishPage = (cards: MaybeMeaning[]) =>
    finishedCards(ctx, keepVisible(cards, includeHidden), attach);
  const favoritesOnly = resolved.favoritesOnly || undefined;
  const searchQuery = resolved.text;
  const folderId = resolved.folderIds[0];
  const tag = resolved.tags[0] ?? "";
  const readExpressionText = expressionTextReader(ctx, parsed.expression);
  const keepQualified = (cards: CardDoc[]) =>
    Effect.filter(cards, (card) =>
      Effect.map(readExpressionText(card), (text) =>
        resolved.matches(card, text)
      )
    );
  const numItems = clampPageSize(args.paginationOpts.numItems);
  const { cursor } = args.paginationOpts;
  const endCursor = args.paginationOpts.endCursor;
  yield* ensureValidRange(range);
  const visualFilters = yield* normalizeVisualFilterArgs(args);
  const savedAtBounds = range ? { gte: range.start, lt: range.end } : undefined;
  const cardFilters = {
    types,
    favoritesOnly,
    createdAtRange: range,
    visualFilters,
  };

  const shuffle = sort === "shuffle";
  const seed = isShuffleSeed(args.shuffleSeed) ? args.shuffleSeed : 0;
  const offsetPage = Effect.fnUntraced(function* <T>(
    ordered: T[],
    load: (items: T[]) => Effect.Effect<MaybeMeaning[]>
  ): Effect.fn.Return<SearchPage, FilesNotConfigured | InvalidCursorError> {
    const offset = Math.min(yield* decodeOffset(cursor), ordered.length);
    const cards = yield* load(ordered.slice(offset, offset + numItems));
    const isDone = ordered.length <= offset + numItems;
    return {
      page: yield* finishPage(cards),
      isDone,
      continueCursor: offsetCursor(isDone, offset + numItems),
    };
  });
  const shuffleWalkPage = Effect.fnUntraced(function* (
    walk: Omit<ShuffleWalkOptions, "seed" | "includeHidden">,
    keep?: (cards: CardDoc[]) => Effect.Effect<CardDoc[]>
  ): Effect.fn.Return<SearchPage, FilesNotConfigured | InvalidCursorError> {
    const result = yield* pageShuffleWalk(
      ctx,
      { ...walk, includeHidden, seed },
      cursor,
      keep ? Math.max(numItems, FOLDER_FILTER_SCAN_BATCH) : numItems
    );
    return {
      page: yield* finishPage(keep ? yield* keep(result.cards) : result.cards),
      isDone: result.continueCursor === null,
      continueCursor: result.continueCursor,
    };
  });
  const inView = (card: CardDoc) => {
    if (showTrashOnly) {
      return card.isDeleted === true;
    }
    if (card.isDeleted === true) {
      return false;
    }
    if (archived === "include") {
      return true;
    }
    return archived === "only"
      ? card.isArchived === true
      : card.isArchived !== true;
  };

  if (resolved.similarity) {
    const { similarity } = resolved;
    const request = similarityRequest(similarity);
    if (request.kind === "like") {
      const anchor = yield* loadCard(ctx, request.cardId);
      if (!anchor || anchor.isDeleted === true) {
        return emptyPage();
      }
    }
    const ranking = yield* cachedSemanticRanking(ctx, request.cacheText);
    if (!ranking) {
      return emptyPage();
    }
    const similar = yield* loadSimilarCards(ctx, {
      userId,
      similarity,
      ranking,
      keep: (card, searchableText) =>
        inView(card) &&
        resolved.matches(card, searchableText) &&
        isSavedAtInRange(cardSavedAt(card), range) &&
        matchesVisualFilters(card, visualFilters),
      text: parsed.text,
      readText: readExpressionText,
    });
    let ordered = similar;
    if (shuffle) {
      ordered = shuffleBySeed(similar, seed, (card) => card._id);
    } else if (sort !== "relevance") {
      ordered = similar.sort((a, b) => compareCardsBySavedAt(a, b, sort));
    }
    // Every card here is one the search asked for, words and all, so none is
    // marked as found by meaning only.
    return yield* offsetPage(ordered, Effect.succeed);
  }

  if (searchQuery || resolved.ocrText) {
    const command =
      folderId ||
      tag ||
      hasSearchQualifiers(parsed) ||
      parsed.phrases.length > 0 ||
      parsed.expression
        ? null
        : resolveQuickSearchCommand(searchQuery);
    if (command) {
      const list = quickCommandList(command, favoritesOnly);
      const keepFiltered = (cards: CardDoc[]) =>
        applyCardLevelFilters(cards, {
          ...cardFilters,
          favoritesOnly: list.favoritesOnly,
        });
      if (shuffle) {
        return yield* shuffleWalkPage(list.list, (cards) =>
          Effect.succeed(keepFiltered(cards))
        );
      }
      const listed = yield* pageKeyed(ctx, cardListRange(list.list, order), {
        cursor,
        endCursor,
        numItems,
      });
      return {
        page: yield* finishPage(keepFiltered(listed.rows)),
        isDone: listed.isDone,
        continueCursor: listed.continueCursor,
      };
    }
    return yield* searchPage(ctx, {
      args,
      resolved,
      userId,
      sort,
      seed,
      offset: clampSearchOffset(yield* decodeOffset(cursor)),
      pageSize: numItems,
      searchQuery,
      visualFilters,
      readExpressionText,
      finishPage,
      parsed,
    });
  }

  if (tag) {
    const keepTagMatches = (cards: CardDoc[]) =>
      Effect.map(keepQualified(cards), (kept) =>
        applyCardLevelFilters(kept.filter(inView), cardFilters)
      );
    const tagRange = (rangeOrder: "asc" | "desc") =>
      tagCardRange(
        { tag, scope, types, favoritesOnly, savedAt: savedAtBounds },
        rangeOrder
      );
    if (shuffle) {
      const rows = yield* takeRange(ctx, tagRange("desc"), SHUFFLE_ROW_LIMIT);
      const cardIds = Array.from(new Set(rows.map((row) => row.cardId)));
      return yield* offsetPage(
        shuffleBySeed(cardIds, seed, (id) => id),
        Effect.fnUntraced(function* (pageIds) {
          return yield* keepTagMatches(yield* loadCards(ctx, pageIds));
        })
      );
    }
    const filtersCards =
      Boolean(folderId) ||
      visualFilters.hasVisualFilters ||
      resolved.hasCardFilters;
    const rows = yield* pageKeyed(ctx, tagRange(order), {
      cursor,
      endCursor,
      numItems: filtersCards
        ? Math.max(numItems, FOLDER_FILTER_SCAN_BATCH)
        : numItems,
    });
    return {
      page: yield* finishPage(
        yield* keepTagMatches(
          yield* loadCards(
            ctx,
            rows.rows.map((row) => row.cardId)
          )
        )
      ),
      isDone: rows.isDone,
      continueCursor: rows.continueCursor,
    };
  }

  const folderRange = (rangeOrder: "asc" | "desc") =>
    folderCardRange(
      { folderId: folderId as string, scope, types, savedAt: savedAtBounds },
      rangeOrder
    );

  if (folderId && shuffle) {
    const rows = yield* takeRange(ctx, folderRange("desc"), SHUFFLE_ROW_LIMIT);
    return yield* offsetPage(
      shuffleBySeed(
        rows.map((row) => row.cardId),
        seed,
        (id) => id
      ),
      Effect.fnUntraced(function* (pageIds) {
        return applyCardLevelFilters(
          yield* keepQualified(yield* loadCards(ctx, pageIds)),
          cardFilters
        );
      })
    );
  }

  if (
    folderId &&
    (visualFilters.hasVisualFilters || favoritesOnly || resolved.hasCardFilters)
  ) {
    const rows = yield* pageKeyed(ctx, folderRange(order), {
      cursor,
      endCursor,
      numItems: Math.max(numItems, FOLDER_FILTER_SCAN_BATCH),
    });
    const cards = yield* keepQualified(
      yield* loadCards(
        ctx,
        rows.rows.map((row) => row.cardId)
      )
    );
    return {
      page: yield* finishPage(applyCardLevelFilters(cards, cardFilters)),
      isDone: rows.isDone,
      continueCursor: rows.continueCursor,
    };
  }

  if (resolved.hasCardFilters || visualFilters.hasVisualFilters) {
    const visualScanTypes = visualFilterTypes(types, visualFilters);
    if (visualScanTypes === "none") {
      return emptyPage();
    }
    const scanTypes = visualScanTypes === "any" ? undefined : visualScanTypes;
    const host =
      sites.length === 1 && !showTrashOnly && archived !== "include"
        ? sites[0]
        : undefined;
    const keepMatches = (cards: CardDoc[]) =>
      Effect.map(keepQualified(cards), (kept) =>
        applyCardLevelFilters(kept, cardFilters)
      );
    if (shuffle) {
      return yield* shuffleWalkPage(
        { scope, favoritesOnly, types: scanTypes, savedAt: savedAtBounds },
        keepMatches
      );
    }
    const driver = host
      ? hostCardListRange(
          {
            host,
            includeHidden,
            scope: archived === "only" ? "archive" : "library",
            savedAt: savedAtBounds,
          },
          order
        )
      : cardListRange(
          {
            scope,
            favoritesOnly,
            includeHidden,
            types: scanTypes,
            savedAt: savedAtBounds,
          },
          order
        );
    const exact =
      host !== undefined &&
      !types?.length &&
      !favoritesOnly &&
      resolved.phrases.length === 0 &&
      !visualFilters.hasVisualFilters;
    const rows = yield* pageKeyed(ctx, driver, {
      cursor,
      endCursor,
      numItems: exact ? numItems : Math.max(numItems, FOLDER_FILTER_SCAN_BATCH),
    });
    return {
      page: yield* finishPage(yield* keepMatches(rows.rows)),
      isDone: rows.isDone,
      continueCursor: rows.continueCursor,
    };
  }

  if (folderId) {
    const rows = yield* pageKeyed(ctx, folderRange(order), {
      cursor,
      endCursor,
      numItems,
    });
    return {
      page: yield* finishPage(
        yield* loadCards(
          ctx,
          rows.rows.map((row) => row.cardId)
        )
      ),
      isDone: rows.isDone,
      continueCursor: rows.continueCursor,
    };
  }

  if (shuffle) {
    return yield* shuffleWalkPage({
      scope,
      favoritesOnly,
      types,
      savedAt: savedAtBounds,
    });
  }

  const listed = yield* pageKeyed(
    ctx,
    cardListRange(
      { scope, favoritesOnly, types, savedAt: savedAtBounds },
      order
    ),
    { cursor, endCursor, numItems }
  );
  const page = args.excludePinned
    ? listed.rows.filter((card) => card.pinPosition === undefined)
    : listed.rows;
  return {
    page: yield* finishPage(page),
    isDone: listed.isDone,
    continueCursor: listed.continueCursor,
  };
});
