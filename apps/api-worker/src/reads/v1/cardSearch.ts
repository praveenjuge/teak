import type { CardType } from "@teak/convex/shared/constants";
import { fuseRankings } from "@teak/convex/shared/search/semantic";
import {
  isCardHidden,
  isHiddenTagList,
  tagKey,
} from "@teak/convex/shared/tags";
import { and, asc, desc, eq, gte, lte } from "drizzle-orm";
import { cardSearchTags } from "../../vault/schema";
import type { CardDoc } from "../cards/finish";
import type { ReadContext } from "../context";
import { type ArchivedFilter, flagEquals, loadCardMap } from "../search/common";
import {
  type DocumentSearchArgs,
  loadSemanticMatches,
  searchCardsByDocument,
  searchCardsByOcrText,
} from "../search/documentSearch";
import { loadSimilarCards } from "../search/similar";
import type { MatchAnchor } from "./cardCursors";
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

// Card search for `/v1/cards`, as `publicApi/search.ts` runs it on Convex.
// Keyword search, image text, meaning matches and similar cards are app
// search's own (src/reads/search: FTS5 where Convex reads its search
// indexes); this file joins them the way the public API does, and reads a
// tag's cards from `cardSearchTags`. As in app search, Convex's read budgets
// (and its "too broad" error past them) are left out.

type Ctx = Pick<ReadContext, "teakUserId" | "vault">;

export const MAX_QUERY_SCAN = 400;

/** `searchCardsByQuery`: a search's cards, by words, image text or meaning. */
export const searchCardsByQuery = (
  ctx: Ctx,
  options: SearchOptions
): CardDoc[] => {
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
      return [];
    }
    return sortCards(
      loadSimilarCards(ctx, {
        userId,
        similarity,
        ranking,
        keep,
        text: options.searchQuery ?? "",
        readText: readTextFor(ctx, options),
      }),
      sort
    );
  }
  const searchQuery = options.searchQuery?.trim() || undefined;
  const ocrText = options.ocrTexts?.join(" ") ?? "";
  if (!(searchQuery || ocrText)) {
    return [];
  }
  const indexFilters = {
    userId,
    isDeleted: options.showTrashOnly ? true : undefined,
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
    const read: DocumentSearchArgs = {
      ...indexFilters,
      searchQuery: searchQuery ?? "",
      type,
      limit: MAX_QUERY_SCAN,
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
  if (!semantic) {
    return (options.keepSearchOrder ? unique : sortCards(unique, sort)).slice(
      0,
      MAX_QUERY_SCAN
    );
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
  return options.keepSearchOrder ? fused : sortCards(fused, sort);
};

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
  // Convex's index range takes the type and favourite only within one
  // archive state; across both it filters the rows it reads.
  const indexed = archived !== "any";
  const by = args.sort === "oldest" ? asc : desc;
  const rows = ctx.vault
    .select({ cardId: t.cardId, isFavorited: t.isFavorited, type: t.type })
    .from(t)
    .where(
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
    )
    .orderBy(by(t.cardSavedAt), by(t.cardId), by(t.creationTime), by(t.id))
    .all()
    .filter(
      (row) =>
        indexed ||
        !(
          (type !== undefined && row.type !== type) ||
          (isFavorited !== undefined &&
            (row.isFavorited === true) !== isFavorited)
        )
    );
  const matchLimit = Math.min(4096, Math.max(1, args.limit));
  const loaded = loadCardMap(
    ctx,
    rows.map((row) => row.cardId)
  );
  const found = new Map<string, CardDoc>();
  for (const row of rows) {
    const card = loaded.get(row.cardId);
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
  const found = (options.types ?? [options.type]).map((type) =>
    searchCardsByExactTag(ctx, {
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
