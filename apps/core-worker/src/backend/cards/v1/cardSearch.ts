import type { CardType } from "@teak/shared/constants";
import { fuseRankings } from "@teak/shared/search/semantic";
import { isCardHidden, isHiddenTagList, tagKey } from "@teak/shared/tags";
import type { ReadContext } from "../../reads/context";
import {
  type ArchivedFilter,
  flagEquals,
  loadCardMap,
} from "../../search/common";
import { loadSemanticMatches } from "../../search/documentSearch";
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
  cards: CardDoc[];
  /** A read filled its cap, so the matches may not be all of them. */
  hitScanBudget: boolean;
}

/** `searchCardsByQuery`: a search's cards, by words, image text or meaning. */
export const searchCardsByQuery = (
  ctx: Ctx,
  options: SearchOptions
): QueryMatches => {
  const userId = ctx.teakUserId ?? "";
  const sort = normalizeSort(options.sort);
  const keep = (card: CardDoc, searchableText?: string) =>
    matchesStructuredFilters(card, options, searchableText);
  if (options.similarity) {
    const { similarity, ranking } = options.similarity;
    if (
      similarity.kind === "like" &&
      !isSimilarAnchorAvailable(ctx, similarity.cardId)
    ) {
      return { cards: [], hitScanBudget: false };
    }
    const similar = loadSimilarCards(ctx, {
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
      resultFilter: keep,
    };
    if (!ocrText) {
      found.push(searchCardsByDocument(ctx, read));
      continue;
    }
    const imageMatches = searchCardsByOcrText(ctx, {
      ...read,
      searchQuery: ocrText,
    });
    const wordMatches = searchQuery
      ? new Set(searchCardsByDocument(ctx, read).map((card) => card._id))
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
  if (!semantic) {
    return {
      cards: (options.keepSearchOrder ? unique : sortCards(unique, sort)).slice(
        0,
        MAX_QUERY_SCAN
      ),
      hitScanBudget,
    };
  }
  // Keyword matches by rank across the type groups, then blended with the
  // meaning ranking.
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
  const { matches, minScore } = loadSemanticMatches(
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
  return {
    cards: options.keepSearchOrder ? fused : sortCards(fused, sort),
    hitScanBudget,
  };
};

/** How many of a tag's cards load at once while its rows are walked. */
const TAG_CARD_CHUNK = 64;

/**
 * `searchCardsByExactTag`: one tag's cards from its tag rows, in the tag
 * index's order (saved date, card, then creation time and ID).
 */
const searchCardsByExactTag = (
  ctx: Pick<ReadContext, "vault">,
  args: {
    archived?: ArchivedFilter;
    createdAfter?: number;
    createdBefore?: number;
    includeHidden?: boolean;
    isDeleted?: true;
    isFavorited?: boolean;
    limit: number;
    resultFilter: (card: CardDoc) => boolean;
    scanBudget: { remaining: number };
    sort: "newest" | "oldest";
    tag: string;
    type?: CardType;
  }
): CardDoc[] => {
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
  // The index range takes the type and favourite only within one archive
  // state; across both the rows read are filtered.
  const indexed = archived !== "any";
  const by = args.sort === "oldest" ? asc : desc;
  const rows = vaultQuery<{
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
  const cardFor = (index: number) => {
    if (index >= loadedThrough) {
      loadedThrough = index + TAG_CARD_CHUNK;
      const chunk = rows.slice(index, loadedThrough);
      for (const [id, card] of loadCardMap(
        ctx,
        chunk.map((row) => row.cardId)
      )) {
        loaded.set(id, card);
      }
    }
    return loaded.get(rows[index]?.cardId ?? "");
  };
  const found = new Map<string, CardDoc>();
  for (const [index, row] of rows.entries()) {
    // Every row read counts, even one the archive-wide range filters out.
    if (args.scanBudget.remaining <= 0) {
      throw searchTooBroad();
    }
    args.scanBudget.remaining -= 1;
    if (
      !indexed &&
      ((type !== undefined && row.type !== type) ||
        (isFavorited !== undefined && (row.isFavorited === 1) !== isFavorited))
    ) {
      continue;
    }
    const card = cardFor(index);
    if (
      card &&
      (includeHidden || !isCardHidden(card)) &&
      args.resultFilter(card)
    ) {
      found.set(card._id, card);
      if (found.size >= matchLimit) {
        break;
      }
    }
  }
  return [...found.values()];
};

/** `searchCardsByTag`: a page of a tag's cards after the anchor. */
export const searchCardsByTag = (
  ctx: Pick<ReadContext, "vault">,
  options: SearchOptions,
  limit: number,
  anchor: MatchAnchor | undefined
): { cards: CardDoc[]; hasMore: boolean } => {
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
  const found = (options.types ?? [options.type]).map((type) =>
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
      resultFilter: (card) =>
        (!anchor || isAfterMatchAnchor(card, anchor, sort)) &&
        matchesStructuredFiltersWithText(ctx, card, options),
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
};
