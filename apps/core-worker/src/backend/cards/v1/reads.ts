import type { Doc } from "@teak/api/appApi/model";
import { CARD_CONTENT_KINDS, type CardListInclude } from "@teak/api/contract";
import { PUBLIC_API_MAX_LIMIT } from "@teak/shared/publicApiLimits";
import { applyQuoteFormattingToList } from "@teak/shared/quoteFormatting";
import {
  combineSearchQueries,
  parseSearchQuery,
} from "@teak/shared/search/qualifiers";
import {
  RELEVANCE_CANDIDATE_LIMIT,
  type RelevanceScore,
} from "@teak/shared/search/relevance";
import { type CardOrderSort, isCardOrderSort } from "@teak/shared/search/sort";
import { isSafeExternalUrl } from "@teak/shared/utils/safeUrl";
import { urlKey } from "@teak/shared/utils/urlKey";
import { Clock, Effect, Option } from "effect";
import type { InvalidCursorError } from "../../reads/appApi";
import type { ReadContext } from "../../reads/context";
import { decodePageCursor, encodePageCursor } from "../../reads/pagination";
import {
  type V1Call,
  V1Error,
  type V1Reads,
  v1Json,
} from "../../reads/v1/envelope";
import { loadCards } from "../../search/common";
import { ORDERED_SORT_CARD_LIMIT, orderCards } from "../../search/ordered";
import { suggestSpelling } from "../../search/spelling";
import { cards, cardTombstones, folders } from "../../vault/schema";
import {
  and,
  asc,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  or,
  orderBy,
  sql,
  whereClause,
} from "../../vault/sqlExpr";
import { vaultDocument, vaultDocuments, vaultRows } from "../../vault/vaultSql";
import { type CardDoc, finishedCardDetail, finishedCards } from "../finish";
import { readOwnCard } from "../reads";
import { CARD_TEXT_KINDS, type CardTextKind, cardContent } from "./cardContent";
import {
  decodeChangesCursor,
  decodeCursor,
  encodeChangesCursor,
  invalidCursor,
  relevanceCursorRanked,
  type TombstoneCursor,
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
import {
  type CardsQueryOptions,
  invalidInput,
  parseCardsQueryOptions,
  parseIncludeSet,
  parseLimit,
  parseOptionalString,
  parseTimestampQuery,
} from "./cardParams";
import { MAX_QUERY_SCAN } from "./cardSearch";
import { relevanceScores, semanticRanking } from "./cardSemantic";
import {
  loadCardLinks,
  serializeCard,
  serializeListCard,
  withTranscripts,
} from "./cardSerialize";
import { matchHighlights } from "./highlightMatches";
import { readSearchDates, understoodSearch } from "./searchUnderstood";

const MAX_SHUFFLE_READS = 4;

const notFound = () => new V1Error(404, "NOT_FOUND", "Card not found");

const emptyList = (extras: Record<string, unknown> = {}) =>
  v1Json(200, {
    items: [],
    pageInfo: { hasMore: false, nextCursor: null },
    ...extras,
  });

const loadCard = Effect.fnUntraced(function* (
  ctx: ReadContext,
  call: V1Call,
  { includeTrashed = false } = {}
): Effect.fn.Return<CardDoc, V1Error> {
  const card = yield* readOwnCard(ctx, call.params.cardId);
  if (!card || (card.isDeleted && !includeTrashed)) {
    return yield* Effect.fail(notFound());
  }
  return card;
});

interface ListArgs {
  folderId?: string;
  options: CardsQueryOptions;
  semanticRanking?: SemanticRanking;
}

const searchOptions = Effect.fnUntraced(function* (
  ctx: ReadContext,
  { folderId, options, semanticRanking }: ListArgs,
  extra: { folderIds: string[]; limit?: number; sort?: "newest" | "oldest" }
): Effect.fn.Return<SearchOptions, V1Error> {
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

const searchCardsPage = Effect.fnUntraced(function* (
  ctx: ReadContext,
  args: ListArgs,
  page: {
    cursor?: string;
    limit: number;
    relevance?: { scores?: RelevanceScore[] };
  }
): Effect.fn.Return<CardsPage, V1Error> {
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

const relevanceForPage = Effect.fn("v1.relevanceForPage")(function* (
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

const scannedPage = Effect.fnUntraced(function* (
  ctx: ReadContext,
  args: ListArgs
): Effect.fn.Return<CardsPage, InvalidCursorError | V1Error> {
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

const shuffledPage = Effect.fnUntraced(function* (
  ctx: ReadContext,
  args: ListArgs,
  seed: number
): Effect.fn.Return<CardsPage, InvalidCursorError | V1Error> {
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
const orderedPage = Effect.fnUntraced(function* (
  ctx: ReadContext,
  args: ListArgs,
  sort: CardOrderSort,
  searches: boolean
): Effect.fn.Return<CardsPage, InvalidCursorError | V1Error> {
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
    InvalidCursorError | V1Error
  > {
    const found = new Map<string, CardDoc>();
    if (args.options.pinnedOnly && !searches) {
      for (const card of (yield* pinnedPage(ctx, args)).items) {
        found.set(card._id, card);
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
          found.set(card._id, card);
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
        return (yield* order()).map((card) => card._id);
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

const pinnedPage = Effect.fnUntraced(function* (
  ctx: ReadContext,
  args: ListArgs
): Effect.fn.Return<CardsPage, V1Error> {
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

const resolveFolder = Effect.fnUntraced(function* (
  ctx: ReadContext,
  call: V1Call,
  options: CardsQueryOptions
): Effect.fn.Return<
  { folderId?: string; options: CardsQueryOptions } | null,
  V1Error
> {
  if (!options.folder) {
    return { options };
  }
  const folder = yield* vaultDocument<Doc<"folders">>(
    ctx.vault,
    folders,
    ctx.vault.sql`WHERE id = ${options.folder} AND deleting_at IS NULL LIMIT 1`
  );
  if (!folder) {
    return yield* Effect.fail(
      new V1Error(404, "NOT_FOUND", "Folder not found")
    );
  }
  if (folder.kind !== "smart") {
    return { folderId: folder._id, options };
  }
  const combined = combineSearchQueries(
    folder.query ?? "",
    call.query.get("q") ?? ""
  );
  if (combined === null) {
    return null;
  }
  const params = new URLSearchParams(call.query);
  params.set("q", combined);
  params.delete("folder");
  return { options: yield* parseCardsQueryOptions(params) };
});

/** The most cards `GET /v1/cards?id=` answers in one call. */
export const MAX_CARD_IDS = PUBLIC_API_MAX_LIMIT;

// Query parameters `id` can't be combined with: it names the cards itself.
const ID_LOOKUP_ONLY = new Set(["id", "include"]);

/**
 * `GET /v1/cards?id=a&id=b`: exactly those cards outside Trash, in the order
 * asked, as one page. Apps that keep a copy of the library use it to fetch
 * fresh signed file links for the cards they are about to show.
 */
const cardsById = Effect.fn("v1.listCardsById")(function* (
  ctx: ReadContext,
  call: V1Call,
  include: Set<CardListInclude>
) {
  const extra = [...new Set(call.query.keys())].filter(
    (key) => !ID_LOOKUP_ONLY.has(key)
  );
  if (extra.length > 0) {
    return yield* Effect.fail(
      invalidInput(
        `Query parameter \`id\` can't be combined with ${extra.map((key) => `\`${key}\``).join(", ")}`
      )
    );
  }
  const ids = [
    ...new Set(
      call.query
        .getAll("id")
        .map((id) => id.trim())
        .filter(Boolean)
    ),
  ];
  if (ids.length > MAX_CARD_IDS) {
    return yield* Effect.fail(
      invalidInput(`Query parameter \`id\` takes at most ${MAX_CARD_IDS} ids`)
    );
  }
  if (ids.length === 0) {
    return emptyList();
  }
  const found = new Map(
    (yield* vaultDocuments<CardDoc>(
      ctx.vault,
      cards,
      sql`${whereClause(and(inArray(cards.id, ids), isNull(cards.isDeleted)))}`
    )).map((card) => [card._id, card])
  );
  const ordered = ids.flatMap((id) => {
    const card = found.get(id as CardDoc["_id"]);
    return card ? [card] : [];
  });
  const finished = yield* finishedCards(ctx, ordered);
  const items = include.has("processing")
    ? yield* withTranscripts(ctx, finished)
    : finished;
  const now = yield* Clock.currentTimeMillis;
  return v1Json(200, {
    items: items.map((card) =>
      serializeListCard(ctx.env, card, call.url, now, include)
    ),
    pageInfo: { hasMore: false, nextCursor: null },
  });
});

/** Whether the same search with `q` instead finds a card with all its words. */
const findsWords = Effect.fnUntraced(
  function* (ctx: ReadContext, call: V1Call, q: string) {
    const query = new URLSearchParams(call.query);
    query.set("q", q);
    query.set("mode", "keyword");
    query.delete("sort");
    const resolved = yield* resolveFolder(
      ctx,
      { ...call, query },
      yield* parseCardsQueryOptions(query)
    );
    if (!resolved || resolved.options.matchesNothing) {
      return false;
    }
    const page = yield* searchCardsPage(ctx, resolved, { limit: 1 });
    return page.wordsMatched === true;
  },
  Effect.orElseSucceed(() => false)
);

const searchedCards = Effect.fnUntraced(function* (
  ctx: ReadContext,
  call: V1Call
) {
  const include = parseIncludeSet(call.query.get("include"));
  if (include === null) {
    return yield* Effect.fail(
      invalidInput(
        "Query parameter `include` must contain only: content, metadata, processing"
      )
    );
  }
  if (call.query.has("id")) {
    return yield* cardsById(ctx, call, include);
  }
  const parsed = yield* parseCardsQueryOptions(call.query);
  const resolved = yield* resolveFolder(ctx, call, parsed);
  if (!resolved) {
    return emptyList();
  }
  const { folderId, options } = resolved;
  if (options.matchesNothing) {
    return emptyList();
  }
  const { similarity } = options;
  const semantic =
    similarity || (options.searchQuery && options.mode !== "keyword")
      ? yield* semanticRanking(ctx, options.semantic)
      : null;
  if (similarity && semantic?.outcome === "rate_limited") {
    return yield* Effect.fail(
      new V1Error(
        429,
        "RATE_LIMITED",
        "Too many searches. Try again in a minute."
      )
    );
  }
  if (similarity && semantic?.outcome === "unavailable") {
    return yield* Effect.fail(
      new V1Error(
        503,
        "SERVICE_UNAVAILABLE",
        "Similar search is unavailable right now. Try again later."
      )
    );
  }
  if (similarity && !semantic?.ranking) {
    return emptyList({
      searchMode: "semantic",
      similarity: semantic?.outcome === "pending" ? "pending" : "unavailable",
    });
  }
  const args: ListArgs = {
    folderId,
    options,
    semanticRanking: semantic?.ranking ?? undefined,
  };
  const bestMatchText =
    options.sort === "relevance" && options.semantic?.kind === "text"
      ? options.semantic.text
      : "";
  const searches =
    options.searchQuery ||
    options.tag ||
    options.qualifiers?.ocrTexts?.length ||
    similarity;
  let relevanceRanked: boolean | undefined;
  let page: CardsPage;
  if (isCardOrderSort(options.sort)) {
    page = yield* orderedPage(ctx, args, options.sort, Boolean(searches));
  } else if (options.pinnedOnly && !(searches || options.sort === "shuffle")) {
    page = yield* pinnedPage(ctx, args);
  } else if (options.sort === "shuffle" && options.shuffleSeed !== undefined) {
    page = yield* shuffledPage(ctx, args, options.shuffleSeed);
  } else if (searches) {
    const relevance =
      options.searchQuery && bestMatchText
        ? yield* relevanceForPage(ctx, args, bestMatchText)
        : undefined;
    relevanceRanked = relevance ? relevance.scores !== undefined : undefined;
    page = yield* searchCardsPage(ctx, args, {
      cursor: options.cursor,
      limit: options.limit,
      relevance,
    });
  } else {
    page = yield* scannedPage(ctx, args);
  }
  const finished = yield* finishedCards(ctx, page.items);
  const items = include.has("processing")
    ? yield* withTranscripts(ctx, finished)
    : finished;
  const highlightMatches = yield* matchHighlights(ctx, items, [
    options.searchQuery ?? "",
    ...(options.qualifiers?.phrases ?? []),
  ]);
  const typed = call.query.get("q") ?? "";
  const didYouMean =
    page.wordsMatched === false && !options.cursor
      ? yield* suggestSpelling(ctx, typed, (suggestion) =>
          findsWords(ctx, call, suggestion)
        )
      : Option.none<string>();
  const now = yield* Clock.currentTimeMillis;
  return v1Json(200, {
    items: items.map((card) => {
      const listed = serializeListCard(ctx.env, card, call.url, now, include);
      const highlightMatch = highlightMatches.get(card._id);
      return highlightMatch ? { ...listed, highlightMatch } : listed;
    }),
    pageInfo: page.pageInfo,
    ...(similarity ? { searchMode: "semantic", similarity: "ok" } : {}),
    ...(options.hasQuery && !similarity
      ? { searchMode: args.semanticRanking ? options.mode : "keyword" }
      : {}),
    ...(relevanceRanked === undefined ? {} : { relevanceRanked }),
    ...Option.match(didYouMean, {
      onNone: () => ({}),
      onSome: (suggestion) => ({ didYouMean: suggestion }),
    }),
  });
});

const listCards = Effect.fn("v1.listCards")(function* (
  ctx: ReadContext,
  call: V1Call
) {
  if (call.query.has("id")) {
    return yield* searchedCards(ctx, call);
  }
  const { date, query, restore } = yield* readSearchDates(call.query, ctx.now);
  const answer = yield* searchedCards(ctx, { ...call, query });
  const parsed = parseSearchQuery(query.get("q") ?? "");
  if (!parsed.canonical && Option.isNone(date)) {
    return answer;
  }
  const body = answer.body as { didYouMean?: string };
  return v1Json(answer.status, {
    ...body,
    ...(body.didYouMean ? { didYouMean: restore(body.didYouMean) } : {}),
    understood: understoodSearch(parsed, date),
  });
});

type ChangesPosition = [number, number, string];

const isChangesPosition = (value: unknown): value is ChangesPosition =>
  Array.isArray(value) &&
  value.length === 3 &&
  typeof value[0] === "number" &&
  typeof value[1] === "number" &&
  typeof value[2] === "string";

const listCardChanges = Effect.fn("v1.listCardChanges")(function* (
  ctx: ReadContext,
  call: V1Call
) {
  if (!call.query.has("since")) {
    return yield* Effect.fail(
      invalidInput("Query parameter `since` is required")
    );
  }
  const since = parseTimestampQuery(call.query.get("since"));
  if (!(typeof since === "number" && Number.isFinite(since))) {
    return yield* Effect.fail(
      invalidInput(
        "Query parameter `since` must be a Unix time in milliseconds"
      )
    );
  }
  const limit = yield* parseLimit(call.query.get("limit"));
  const decoded = yield* decodeChangesCursor(
    parseOptionalString(call.query.get("cursor"))
  );
  const active: CardDoc[] = [];
  const deletedIds: string[] = [];
  let tombstoneAfter: TombstoneCursor | undefined;
  const respond = (pageInfo: { hasMore: boolean; nextCursor: string | null }) =>
    finishedCards(ctx, active).pipe(
      Effect.flatMap(
        Effect.fnUntraced(function* (finished) {
          const now = yield* Clock.currentTimeMillis;
          return v1Json(200, {
            deletedIds,
            items: (yield* withTranscripts(ctx, finished)).map((card) =>
              serializeCard(ctx.env, card, call.url, now)
            ),
            pageInfo,
          });
        })
      )
    );
  if (decoded.phase === "cards") {
    const position = yield* decodePageCursor(decoded.cursor, isChangesPosition);
    const rows =
      position === "end"
        ? []
        : yield* vaultDocuments<CardDoc>(
            ctx.vault,
            cards,
            sql`${whereClause(
              and(
                gte(cards.updatedAt, since),
                position ? changesAfter(position) : undefined
              )
            )} ${orderBy(
              asc(cards.updatedAt),
              asc(cards.creationTime),
              asc(cards.id)
            )} LIMIT ${limit}`
          );
    for (const card of rows) {
      if (card.isDeleted) {
        deletedIds.push(card._id);
      } else {
        active.push(card);
      }
    }
    const last = rows.at(-1);
    if (rows.length === limit && last) {
      return yield* respond({
        hasMore: true,
        nextCursor: encodeChangesCursor({
          phase: "cards",
          cursor: encodePageCursor([
            last.updatedAt,
            last._creationTime,
            last._id,
          ]),
        }),
      });
    }
  } else {
    tombstoneAfter = decoded.after;
  }
  const remaining = limit - active.length - deletedIds.length;
  if (remaining <= 0) {
    return yield* respond({
      hasMore: true,
      nextCursor: encodeChangesCursor({ phase: "tombstones" }),
    });
  }
  const lowerBound = Math.max(since, tombstoneAfter?.deletedAt ?? since);
  const tombstones = yield* vaultDocuments<Doc<"cardTombstones">>(
    ctx.vault,
    cardTombstones,
    ctx.vault
      .sql`WHERE deleted_at >= ${lowerBound} ${tombstoneAfter ? ctx.vault.sql`AND (deleted_at > ${tombstoneAfter.deletedAt} OR creation_time > ${tombstoneAfter.creationTime})` : ctx.vault.sql``} ORDER BY deleted_at, creation_time, id LIMIT ${remaining + 1}`
  );
  const taken = tombstones.slice(0, remaining);
  deletedIds.push(...taken.map((row) => row.cardId));
  const last = taken.at(-1);
  return yield* respond(
    tombstones.length > remaining && last
      ? {
          hasMore: true,
          nextCursor: encodeChangesCursor({
            phase: "tombstones",
            after: {
              creationTime: last._creationTime,
              deletedAt: last.deletedAt,
            },
          }),
        }
      : { hasMore: false, nextCursor: null }
  );
});

const changesAfter = ([updatedAt, creationTime, id]: ChangesPosition) =>
  or(
    gt(cards.updatedAt, updatedAt),
    and(eq(cards.updatedAt, updatedAt), gt(cards.creationTime, creationTime)),
    and(
      eq(cards.updatedAt, updatedAt),
      eq(cards.creationTime, creationTime),
      gt(cards.id, id)
    )
  );

const findDuplicateCard = Effect.fnUntraced(function* (
  ctx: ReadContext,
  call: V1Call
) {
  const url = call.query.get("url")?.trim();
  if (!url || url.length > 8192 || !isSafeExternalUrl(url)) {
    return yield* Effect.fail(invalidInput("Provide an HTTP or HTTPS URL"));
  }
  const key = urlKey(url);
  const [row] = key
    ? yield* vaultRows<{ id: string }>(
        ctx.vault.sql<{
          id: string;
        }>`SELECT id FROM cards WHERE url_key = ${key} AND is_deleted IS NULL ORDER BY creation_time DESC, id DESC LIMIT 1`
      )
    : [];
  return v1Json(200, { cardId: row?.id ?? null });
});

/** One card as `getCard` answers it. */
export const cardAnswer = Effect.fnUntraced(function* (
  ctx: Pick<ReadContext, "env" | "vault">,
  card: CardDoc,
  url: string
) {
  return serializeCard(
    ctx.env,
    yield* finishedCardDetail(ctx, card),
    url,
    yield* Clock.currentTimeMillis,
    yield* loadCardLinks(ctx, card)
  );
});

const getCard = Effect.fn("v1.getCard")(function* (
  ctx: ReadContext,
  call: V1Call
) {
  const includeTrashed = call.query.get("includeTrashed");
  if (includeTrashed !== null && !["true", "false"].includes(includeTrashed)) {
    return yield* Effect.fail(
      invalidInput("Query parameter `includeTrashed` must be `true` or `false`")
    );
  }
  const card = yield* loadCard(ctx, call, {
    includeTrashed: includeTrashed === "true",
  });
  return v1Json(200, yield* cardAnswer(ctx, card, call.url));
});

const getCardContent = Effect.fn("v1.getCardContent")(function* (
  ctx: ReadContext,
  call: V1Call
) {
  const kind = call.query.get("kind");
  if (kind !== null && !(CARD_TEXT_KINDS as readonly string[]).includes(kind)) {
    return yield* Effect.fail(
      invalidInput(
        `Query parameter \`kind\` must be one of: ${CARD_CONTENT_KINDS.join(", ")}`
      )
    );
  }
  const card = yield* loadCard(ctx, call);
  return v1Json(
    200,
    yield* cardContent(
      ctx,
      card,
      (kind ?? undefined) as CardTextKind | undefined
    )
  );
});

export const CARD_V1_READS: V1Reads = {
  listCards,
  listCardChanges,
  findDuplicateCard,
  getCard,
  getCardContent,
};
