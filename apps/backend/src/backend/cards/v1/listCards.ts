import type { CardListInclude } from "@teak/api/contract";
import { PUBLIC_API_MAX_LIMIT } from "@teak/shared/service/publicApiLimits";
import {
  combineSearchQueries,
  parseSearchQuery,
} from "@teak/shared/search/qualifiers";
import { isCardOrderSort } from "@teak/shared/search/sort";
import { Clock, Effect, Option } from "effect";
import type { Doc } from "../../documents/model";
import type { ReadContext } from "../../reads/context";
import { type V1Call, V1Error, v1Json } from "../../reads/v1/envelope";
import { suggestSpelling } from "../../search/spelling";
import { cards, folders } from "../../vault/schema";
import { and, inArray, isNull, sql, whereClause } from "../../vault/sqlExpr";
import { vaultDocument, vaultDocuments } from "../../vault/vaultSql";
import { type CardDoc, finishedCards } from "../finish";
import type { CardsPage } from "./cardList";
import {
  type CardsQuery,
  type CardsQueryOptions,
  cardsQueryOptions,
  invalidInput,
  parseIncludeSet,
} from "./cardParams";
import { semanticRanking } from "./cardSemantic";
import { serializeListCard, withTranscripts } from "./cardSerialize";
import { matchHighlights } from "./highlightMatches";
import { readSearchDates, understoodSearch } from "./searchUnderstood";
import {
  type ListArgs,
  orderedPage,
  pinnedPage,
  relevanceForPage,
  scannedPage,
  searchCardsPage,
  shuffledPage,
} from "./listPages";

// `GET /v1/cards`: which cards a list or search names, and the page of them.

const emptyList = (extras: Record<string, unknown> = {}) =>
  v1Json(200, {
    items: [],
    pageInfo: { hasMore: false, nextCursor: null },
    ...extras,
  });

const resolveFolder = Effect.fnUntraced(function* (
  ctx: ReadContext,
  call: V1Call<"listCards">,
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
    return { folderId: folder.id, options };
  }
  const { folder: _folder, ...query } = call.query;
  const combined = combineSearchQueries(folder.query ?? "", query.q ?? "");
  if (combined === null) {
    return null;
  }
  return { options: yield* cardsQueryOptions({ ...query, q: combined }) };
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
  call: V1Call<"listCards">,
  include: Set<CardListInclude>
) {
  const extra = Object.keys(call.query).filter(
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
    ...new Set((call.query.id ?? []).map((id) => id.trim()).filter(Boolean)),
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
    )).map((card) => [card.id, card])
  );
  const ordered = ids.flatMap((id) => {
    const card = found.get(id as CardDoc["id"]);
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
  function* (ctx: ReadContext, call: V1Call<"listCards">, q: string) {
    const { sort: _sort, ...rest } = call.query;
    const query: CardsQuery = { ...rest, mode: "keyword", q };
    const resolved = yield* resolveFolder(
      ctx,
      { ...call, query },
      yield* cardsQueryOptions(query)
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
  call: V1Call<"listCards">
) {
  const include = parseIncludeSet(call.query.include);
  if (include === null) {
    return yield* Effect.fail(
      invalidInput(
        "Query parameter `include` must contain only: content, metadata, processing"
      )
    );
  }
  if (call.query.id) {
    return yield* cardsById(ctx, call, include);
  }
  const parsed = yield* cardsQueryOptions(call.query);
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
  const typed = call.query.q ?? "";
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
      const highlightMatch = highlightMatches.get(card.id);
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

export const listCards = Effect.fn("v1.listCards")(function* (
  ctx: ReadContext,
  call: V1Call<"listCards">
) {
  if (call.query.id) {
    return yield* searchedCards(ctx, call);
  }
  const { date, query, restore } = yield* readSearchDates(call.query, ctx.now);
  const answer = yield* searchedCards(ctx, { ...call, query });
  const parsed = parseSearchQuery(query.q ?? "");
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
