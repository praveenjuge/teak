import type { CardType } from "@teak/shared/constants";
import { fuseRankings } from "@teak/shared/search/semantic";
import { tokenizeSearchInput } from "@teak/shared/search/tokenization";
import { isCardHidden, isHiddenTagList, tagKey } from "@teak/shared/tags";
import { Effect } from "effect";
import type { ReadContext } from "../../reads/context";
import type { V1Error } from "../../reads/v1/envelope";
import {
  type ArchivedFilter,
  flagEquals,
  loadCardMap,
} from "../../search/common";
import { loadSemanticMatches } from "../../search/documentSearch";
import { type MaybeMeaning, markMeaning } from "../../search/meaning";
import { loadSimilarCards } from "../../search/similar";
import { cardSearchTags } from "../../vault/schema";
import {
  and,
  asc,
  desc,
  eq,
  gte,
  lte,
  orderBy,
  sql,
  whereClause,
} from "../../vault/sqlExpr";
import { vaultQuery } from "../../vault/vaultSql";
import type { CardDoc } from "../finish";
import type { MatchAnchor } from "./cardCursors";
import {
  type BudgetedSearch,
  type ScanBudget,
  searchCardsByDocument,
  searchCardsByOcrText,
  searchTooBroad,
} from "./cardDocuments";
import {
  cardListScope,
  isAfterMatchAnchor,
  matchesStructuredFilters,
  matchesStructuredFiltersWithText,
  normalizeSort,
  normalizeTag,
  readTextFor,
  type SearchOptions,
  scopeArchivedMatch,
  sortCards,
} from "./cardFilters";
import { isSimilarAnchorAvailable } from "./cardSemantic";

// Card search for `/v1/cards`. Meaning matches and similar cards are app
// search's own (src/backend/search); keyword and image-text reads keep their
// read budgets (cardDocuments.ts), and a tag's cards come from
// `cardSearchTags`, at most 4,096 rows a search. Past a budget the answer is
// the "too broad" error.

type Ctx = Pick<ReadContext, "teakUserId" | "vault">;

export const MAX_QUERY_SCAN = 400;

export interface QueryMatches {
  cards: MaybeMeaning[];
  hitScanBudget: boolean;
  /** On a search with words: whether any card holds them all. */
  wordsMatched?: boolean;
}

export const searchCardsByQuery = Effect.fnUntraced(function* (
  ctx: Ctx,
  options: SearchOptions
): Effect.fn.Return<QueryMatches, V1Error> {
  const userId = ctx.teakUserId ?? "";
  const sort = normalizeSort(options.sort);
  const keep = (card: CardDoc, searchableText?: string) =>
    matchesStructuredFilters(card, options, searchableText);
  if (options.similarity) {
    const { similarity, ranking } = options.similarity;
    if (
      similarity.kind === "like" &&
      !(yield* isSimilarAnchorAvailable(ctx, similarity.cardId))
    ) {
      return { cards: [], hitScanBudget: false };
    }
    const similar = yield* loadSimilarCards(ctx, {
      userId,
      similarity,
      ranking,
      keep,
      text: options.searchQuery ?? "",
      readText: readTextFor(ctx, options),
    });
    return { cards: sortCards(similar, sort), hitScanBudget: false };
  }
  const searchQuery = options.searchQuery?.trim() || undefined;
  const ocrText = options.ocrTexts?.join(" ") ?? "";
  if (!(searchQuery || ocrText)) {
    return { cards: [], hitScanBudget: false };
  }
  const scanBudget: ScanBudget = { remaining: 4096, hitSearchLimit: false };
  const indexFilters = {
    userId,
    isDeleted: options.showTrashOnly ? (true as const) : undefined,
    archived: options.archived,
    isFavorited: options.favorited,
    urlHost: options.sites?.length === 1 ? options.sites[0] : undefined,
    includeHidden: options.includeHidden,
  };
  const { semantic } = options;
  const words = tokenizeSearchInput(searchQuery ?? "").map((word) =>
    word.toLowerCase()
  );
  const holdsEveryWord = (searchableText: string) => {
    const text = searchableText.toLowerCase();
    return words.every((word) => text.includes(word));
  };
  const holdingWords = new Set<string>();
  const found: CardDoc[][] = [];
  for (const type of semantic?.mode === "semantic"
    ? []
    : (options.types ?? [options.type])) {
    const read: BudgetedSearch = {
      ...indexFilters,
      searchQuery: searchQuery ?? "",
      type,
      limit: MAX_QUERY_SCAN,
      scanBudget,
      resultFilter: (card, searchableText) => {
        const kept = keep(card, searchableText);
        if (kept && holdsEveryWord(searchableText)) {
          holdingWords.add(card._id);
        }
        return kept;
      },
    };
    if (!ocrText) {
      found.push(yield* searchCardsByDocument(ctx, read));
      continue;
    }
    const imageMatches = yield* searchCardsByOcrText(ctx, {
      ...read,
      searchQuery: ocrText,
    });
    const wordMatches = searchQuery
      ? new Set(
          (yield* searchCardsByDocument(ctx, read)).map((card) => card._id)
        )
      : null;
    found.push(
      wordMatches
        ? imageMatches.filter((card) => wordMatches.has(card._id))
        : imageMatches
    );
  }
  const unique = [
    ...new Map(found.flat().map((card) => [card._id, card] as const)).values(),
  ];
  const hitScanBudget = scanBudget.hitSearchLimit === true;
  const wordsMatched = unique.some((card) => holdingWords.has(card._id));
  if (!semantic) {
    return {
      cards: (options.keepSearchOrder ? unique : sortCards(unique, sort)).slice(
        0,
        MAX_QUERY_SCAN
      ),
      hitScanBudget,
      wordsMatched,
    };
  }
  const keywordOrder: string[] = [];
  const longest = Math.max(0, ...found.map((group) => group.length));
  for (let rank = 0; rank < longest; rank += 1) {
    for (const group of found) {
      const card = group[rank];
      if (card) {
        keywordOrder.push(card._id);
      }
    }
  }
  const cardsById = new Map<string, CardDoc>(
    unique.map((card) => [card._id, card] as const)
  );
  const { matches, minScore } = yield* loadSemanticMatches(
    ctx,
    { ...indexFilters, type: options.type },
    semantic.ranking,
    cardsById,
    {
      wordsMatched: unique.length > 0,
      keep,
      withText: Boolean(options.phrases?.length),
      readText: readTextFor(ctx, options),
    }
  );
  const fused = fuseRankings(keywordOrder, matches, {
    mode: semantic.mode,
    limit: MAX_QUERY_SCAN,
    minScore,
  }).flatMap((cardId) => cardsById.get(cardId) ?? []);
  const marked = yield* markMeaning(
    ctx,
    fused,
    new Set(
      matches.flatMap(({ cardId, score }) =>
        score >= minScore && !holdingWords.has(cardId) ? [cardId] : []
      )
    ),
    holdsEveryWord
  );
  return {
    cards: options.keepSearchOrder ? marked : sortCards(marked, sort),
    hitScanBudget,
    wordsMatched,
  };
});

const TAG_CARD_CHUNK = 64;

const searchCardsByExactTag = Effect.fnUntraced(function* (
  ctx: Pick<ReadContext, "vault">,
  args: {
    archived?: ArchivedFilter;
    createdAfter?: number;
    createdBefore?: number;
    includeHidden?: boolean;
    isDeleted?: true;
    isFavorited?: boolean;
    limit: number;
    resultFilter: (card: CardDoc) => Effect.Effect<boolean>;
    scanBudget: { remaining: number };
    sort: "newest" | "oldest";
    tag: string;
    type?: CardType;
  }
): Effect.fn.Return<CardDoc[], V1Error> {
  const tag = tagKey(args.tag);
  if (!tag) {
    return [];
  }
  const includeHidden = args.includeHidden || isHiddenTagList([tag]);
  const { isFavorited, type } = args;
  const archived = scopeArchivedMatch(
    cardListScope(args.archived, args.isDeleted === true)
  );
  const t = cardSearchTags;
  const indexed = archived !== "any";
  const by = args.sort === "oldest" ? asc : desc;
  const rows = yield* vaultQuery<{
    cardId: string;
    isFavorited: number | null;
    type: string;
  }>(
    ctx.vault,
    sql`SELECT ${t.cardId} AS "cardId", ${t.isFavorited} AS "isFavorited", ${t.type} AS "type" FROM ${t} ${whereClause(
      and(
        eq(t.tag, tag),
        flagEquals(t.isDeleted, args.isDeleted),
        gte(t.cardSavedAt, args.createdAfter ?? Number.MIN_SAFE_INTEGER),
        lte(t.cardSavedAt, args.createdBefore ?? Number.MAX_SAFE_INTEGER),
        ...(indexed ? [flagEquals(t.isArchived, archived)] : []),
        ...(indexed && type !== undefined ? [eq(t.type, type)] : []),
        ...(indexed && isFavorited !== undefined
          ? [flagEquals(t.isFavorited, isFavorited ? true : undefined)]
          : [])
      )
    )} ${orderBy(by(t.cardSavedAt), by(t.cardId), by(t.creationTime), by(t.id))} LIMIT ${Math.max(0, args.scanBudget.remaining) + 1}`
  );
  const matchLimit = Math.min(4096, Math.max(1, args.limit));
  // Cards load as the walk reaches their rows, so a short page doesn't load
  // the whole range.
  const loaded = new Map<string, CardDoc>();
  let loadedThrough = 0;
  const cardFor = Effect.fnUntraced(function* (index: number) {
    if (index >= loadedThrough) {
      loadedThrough = index + TAG_CARD_CHUNK;
      const chunk = rows.slice(index, loadedThrough);
      for (const [id, card] of yield* loadCardMap(
        ctx,
        chunk.map((row) => row.cardId)
      )) {
        loaded.set(id, card);
      }
    }
    return loaded.get(rows[index]?.cardId ?? "");
  });
  const found = new Map<string, CardDoc>();
  for (const [index, row] of rows.entries()) {
    if (args.scanBudget.remaining <= 0) {
      return yield* Effect.fail(searchTooBroad());
    }
    args.scanBudget.remaining -= 1;
    if (
      !indexed &&
      ((type !== undefined && row.type !== type) ||
        (isFavorited !== undefined && (row.isFavorited === 1) !== isFavorited))
    ) {
      continue;
    }
    const card = yield* cardFor(index);
    if (
      card &&
      (includeHidden || !isCardHidden(card)) &&
      (yield* args.resultFilter(card))
    ) {
      found.set(card._id, card);
      if (found.size >= matchLimit) {
        break;
      }
    }
  }
  return [...found.values()];
});

export const searchCardsByTag = Effect.fnUntraced(function* (
  ctx: Pick<ReadContext, "vault">,
  options: SearchOptions,
  limit: number,
  anchor: MatchAnchor | undefined
): Effect.fn.Return<{ cards: CardDoc[]; hasMore: boolean }, V1Error> {
  const tag = normalizeTag(options.tag);
  if (!tag) {
    return { cards: [], hasMore: false };
  }
  const sort = normalizeSort(options.sort);
  let { createdAfter, createdBefore } = options;
  if (anchor && sort === "newest") {
    createdBefore = Math.min(createdBefore ?? anchor.savedAt, anchor.savedAt);
  } else if (anchor) {
    createdAfter = Math.max(createdAfter ?? anchor.savedAt, anchor.savedAt);
  }
  const scanBudget = { remaining: 4096 };
  const found = yield* Effect.forEach(options.types ?? [options.type], (type) =>
    searchCardsByExactTag(ctx, {
      scanBudget,
      tag,
      isDeleted: options.showTrashOnly ? true : undefined,
      archived: options.archived,
      isFavorited: options.favorited,
      type,
      createdAfter,
      createdBefore,
      limit: limit + 1,
      sort,
      includeHidden: options.includeHidden,
      resultFilter: Effect.fnUntraced(function* (card) {
        return (
          (!anchor || isAfterMatchAnchor(card, anchor, sort)) &&
          (yield* matchesStructuredFiltersWithText(ctx, card, options))
        );
      }),
    })
  );
  const sorted = sortCards(
    [
      ...new Map(
        found.flat().map((card) => [card._id, card] as const)
      ).values(),
    ],
    sort
  );
  return { cards: sorted.slice(0, limit), hasMore: sorted.length > limit };
});
