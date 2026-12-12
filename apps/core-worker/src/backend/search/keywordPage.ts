import type { parseSearchQuery } from "@teak/shared/search/qualifiers";
import {
  currentRelevanceScores,
  orderByRelevance,
} from "@teak/shared/search/relevance";
import { buildCardSearchText } from "@teak/shared/search/searchText";
import { fuseRankings, semanticQueryText } from "@teak/shared/search/semantic";
import { shuffleBySeed } from "@teak/shared/search/shuffle";
import {
  type CardListSort,
  compareCardsBySavedAt,
} from "@teak/shared/search/sort";
import { matchesVisualFilters } from "@teak/shared/search/visualFilters";
import { Effect, Result } from "effect";
import type { FilesNotConfigured } from "../cards/fileUrls";
import type { CardDoc, CardWithUrls } from "../cards/finish";
import type { ReadContext } from "../reads/context";
import { encodePageCursor } from "../reads/pagination";
import { cachedRelevanceScores, cachedSemanticRanking } from "./caches";
import { cardSavedAt, isSavedAtInRange, loadCardMap } from "./common";
import {
  isSearchTooBroad,
  loadSemanticMatches,
  type SearchCandidate,
  searchCandidateOf,
  searchCandidatesByDocument,
  searchCardsByDocument,
  searchCardsByOcrText,
} from "./documentSearch";
import type { normalizeVisualFilterArgs } from "./filters";
import { type CardSearchDocument, SEARCH_INDEX_RESULT_LIMIT } from "./fts";
import type { searchCardsPaginatedArgs } from "./paginated";
import type { resolveSearch } from "./planner";

// A keyword search, with meaning matches fused in when a ranking is cached,
// ordered by date, relevance or a seeded shuffle and paged by offset into
// its first 401 matches (the search branch of `searchCardsPaginated`).

export interface SearchPage {
  continueCursor: string | null;
  isDone: boolean;
  page: CardWithUrls[];
}

export type MaybeMeaning = CardDoc & { matchedByMeaning?: true };

const SEARCH_PAGE_CANDIDATE_LIMIT = 401;

export const offsetCursor = (isDone: boolean, next: number) =>
  isDone ? null : encodePageCursor({ offset: next });

const withMeaning = (
  card: CardDoc,
  matchedByMeaning: ReadonlySet<string>
): MaybeMeaning =>
  matchedByMeaning.has(card._id) ? { ...card, matchedByMeaning: true } : card;

export interface SearchPageInput {
  args: typeof searchCardsPaginatedArgs.Type;
  finishPage: (
    cards: MaybeMeaning[]
  ) => Effect.Effect<CardWithUrls[], FilesNotConfigured>;
  offset: number;
  pageSize: number;
  parsed: ReturnType<typeof parseSearchQuery>;
  readExpressionText: (card: CardDoc) => string | undefined;
  resolved: NonNullable<ReturnType<typeof resolveSearch>>;
  searchQuery: string;
  seed: number;
  sort: CardListSort;
  userId: string;
  visualFilters: ReturnType<typeof normalizeVisualFilterArgs>;
}

/** A keyword (and meaning) search, ranked, then paged by offset. */
export const searchPage = Effect.fn("search.searchPage")(function* (
  ctx: ReadContext,
  input: SearchPageInput
) {
  const { args, resolved, userId, sort, offset, pageSize } = input;
  const { visualFilters, readExpressionText, parsed } = input;
  const range = args.createdAtRange;
  const { archived, types, sites, includeHidden } = resolved;
  const favoritesOnly = resolved.favoritesOnly || undefined;
  const shuffle = sort === "shuffle";
  const typesSet = new Set(types || []);
  const hasMultiTypeFilter = typesSet.size > 1;
  const matchesFilters = (card: CardDoc, searchableText?: string) =>
    resolved.matches(card, searchableText) &&
    isSavedAtInRange(cardSavedAt(card), range) &&
    (!hasMultiTypeFilter || typesSet.has(card.type)) &&
    matchesVisualFilters(card, visualFilters);
  const searchArgs = {
    userId,
    searchQuery: input.searchQuery,
    isDeleted: args.showTrashOnly ? true : undefined,
    archived,
    isFavorited: favoritesOnly ? true : undefined,
    type: types?.length === 1 ? types[0] : undefined,
    urlHost: sites.length === 1 ? sites[0] : undefined,
    includeHidden,
    limit: SEARCH_PAGE_CANDIDATE_LIMIT,
  };
  const mode = args.mode ?? "hybrid";
  const semanticText = mode === "keyword" ? "" : semanticQueryText(parsed);
  const ranking = semanticText
    ? yield* cachedSemanticRanking(ctx, semanticText)
    : null;
  const keywordSearch = !(mode === "semantic" && ranking);
  const relevanceText = sort === "relevance" ? semanticQueryText(parsed) : "";
  const pageOf = Effect.fnUntraced(function* (
    ordered: SearchCandidate[],
    matchedByMeaning: ReadonlySet<string>
  ) {
    const slice = ordered.slice(offset, offset + pageSize);
    const loaded = loadCardMap(
      ctx,
      slice.flatMap((candidate) => (candidate.card ? [] : [candidate.cardId]))
    );
    const page = slice.flatMap((candidate) => {
      const card = candidate.card ?? loaded.get(candidate.cardId);
      return card ? [withMeaning(card, matchedByMeaning)] : [];
    });
    const isDone = ordered.length <= offset + pageSize;
    const answer: SearchPage = {
      page: yield* input.finishPage(page),
      isDone,
      continueCursor: offsetCursor(isDone, offset + pageSize),
    };
    return answer;
  });
  const semanticOptions = (wordsMatched: boolean) => ({
    wordsMatched,
    keep: matchesFilters,
    withText: resolved.phrases.length > 0,
    readText: readExpressionText,
  });

  const { matchesDocument } = resolved;
  if (
    matchesDocument &&
    !resolved.ocrText &&
    !visualFilters.hasVisualFilters &&
    !(relevanceText && args.useRelevanceScores)
  ) {
    const keepDocument = (document: CardSearchDocument, savedAt: number) =>
      matchesDocument(document) &&
      isSavedAtInRange(savedAt, range) &&
      (!hasMultiTypeFilter || typesSet.has(document.type));
    const keeps = (candidate: SearchCandidate) =>
      candidate.document
        ? keepDocument(candidate.document, candidate.savedAt)
        : candidate.card !== undefined &&
          matchesFilters(candidate.card, candidate.searchableText);
    let candidates: SearchCandidate[] = [];
    if (keywordSearch) {
      candidates = Result.try(() =>
        searchCandidatesByDocument(ctx, {
          ...searchArgs,
          keepDocument,
          resultFilter: matchesFilters,
        })
      ).pipe(
        Result.getOrElse((error) => {
          if (!isSearchTooBroad(error)) {
            throw error;
          }
          // Read the index's full 1,024 without filters, then filter.
          return searchCandidatesByDocument(ctx, {
            ...searchArgs,
            limit: SEARCH_INDEX_RESULT_LIMIT,
          });
        })
      );
    }
    const matched = candidates
      .filter(keeps)
      .slice(0, SEARCH_PAGE_CANDIDATE_LIMIT);
    let ordered = matched;
    const matchedByMeaning = new Set<string>();
    if (ranking) {
      const keywordMatches = new Map(
        matched.map((candidate) => [candidate.cardId, candidate] as const)
      );
      const meaningMatches = new Map<string, CardDoc>();
      const { matches: semantic, minScore } = loadSemanticMatches(
        ctx,
        searchArgs,
        ranking,
        {
          has: (cardId) =>
            keywordMatches.has(cardId) || meaningMatches.has(cardId),
          set: (cardId, card) => meaningMatches.set(cardId, card),
        },
        semanticOptions(
          matched.some((candidate) =>
            resolved.matchesWords(candidate.searchableText)
          )
        )
      );
      for (const match of semantic) {
        const keywordMatch = keywordMatches.get(match.cardId);
        if (
          match.score >= minScore &&
          !(keywordMatch && resolved.matchesWords(keywordMatch.searchableText))
        ) {
          matchedByMeaning.add(match.cardId);
        }
      }
      ordered = fuseRankings(
        matched.map((candidate) => candidate.cardId),
        semantic,
        { mode, limit: SEARCH_PAGE_CANDIDATE_LIMIT, minScore }
      ).flatMap((cardId) => {
        const candidate = keywordMatches.get(cardId);
        if (candidate) {
          return [candidate];
        }
        const card = meaningMatches.get(cardId);
        return card ? [searchCandidateOf(card)] : [];
      });
    }
    if (shuffle) {
      ordered = shuffleBySeed(ordered, input.seed, (item) => item.cardId);
    } else if (!relevanceText) {
      const asSaved = (candidate: SearchCandidate) => ({
        createdAt: candidate.savedAt,
        savedAt: candidate.savedAt,
        _creationTime: candidate.creationTime,
      });
      ordered.sort((left, right) =>
        compareCardsBySavedAt(asSaved(left), asSaved(right), sort)
      );
    }
    return yield* pageOf(ordered, matchedByMeaning);
  }

  const searchTexts = new Map<string, string>();
  const readKeywordMatches = (options: {
    limit: number;
    resultFilter?: typeof matchesFilters;
  }): CardDoc[] => {
    const read = { ...searchArgs, ...options, searchTexts };
    if (!resolved.ocrText) {
      return searchCardsByDocument(ctx, read);
    }
    const imageMatches = searchCardsByOcrText(ctx, {
      ...read,
      searchQuery: resolved.ocrText,
    });
    if (!input.searchQuery) {
      return imageMatches;
    }
    const wordMatches = new Set(
      searchCardsByDocument(ctx, read).map((card) => card._id)
    );
    return imageMatches.filter((card) => wordMatches.has(card._id));
  };
  let searchResults: CardDoc[] = [];
  if (keywordSearch) {
    searchResults = Result.try(() =>
      readKeywordMatches({
        limit: SEARCH_PAGE_CANDIDATE_LIMIT,
        resultFilter: matchesFilters,
      })
    ).pipe(
      Result.getOrElse((error) => {
        if (!isSearchTooBroad(error)) {
          throw error;
        }
        // A retry that is too broad again fails the search.
        return readKeywordMatches({ limit: SEARCH_INDEX_RESULT_LIMIT });
      })
    );
  }
  const uniqueResults = searchResults
    .filter((card) => matchesFilters(card, searchTexts.get(card._id)))
    .slice(0, SEARCH_PAGE_CANDIDATE_LIMIT);

  let filteredResults = uniqueResults;
  const matchedByMeaning = new Set<string>();
  if (ranking) {
    const cardsById = new Map<string, CardDoc>(
      uniqueResults.map((card) => [card._id, card] as const)
    );
    const keywordMatches = new Set<string>(cardsById.keys());
    const holdsEveryWord = (card: CardDoc) =>
      resolved.matchesWords(
        searchTexts.get(card._id) ?? buildCardSearchText(card)
      );
    const { matches: semantic, minScore } = loadSemanticMatches(
      ctx,
      searchArgs,
      ranking,
      cardsById,
      semanticOptions(uniqueResults.some(holdsEveryWord))
    );
    for (const match of semantic) {
      const keywordMatch = keywordMatches.has(match.cardId)
        ? cardsById.get(match.cardId)
        : undefined;
      if (
        match.score >= minScore &&
        !(keywordMatch && holdsEveryWord(keywordMatch))
      ) {
        matchedByMeaning.add(match.cardId);
      }
    }
    filteredResults = fuseRankings(
      uniqueResults.map((card) => card._id),
      semantic,
      { mode, limit: SEARCH_PAGE_CANDIDATE_LIMIT, minScore }
    ).flatMap((cardId) => cardsById.get(cardId) ?? []);
  }

  let sorted: CardDoc[];
  if (shuffle) {
    sorted = shuffleBySeed(filteredResults, input.seed, (card) => card._id);
  } else if (relevanceText) {
    sorted = args.useRelevanceScores
      ? orderByRelevance(
          filteredResults,
          currentRelevanceScores(
            yield* cachedRelevanceScores(ctx, relevanceText),
            filteredResults
          )
        )
      : filteredResults;
  } else {
    sorted = filteredResults.sort((a, b) => compareCardsBySavedAt(a, b, sort));
  }
  const isDone = sorted.length <= offset + pageSize;
  const answer: SearchPage = {
    page: yield* input.finishPage(
      sorted
        .slice(offset, offset + pageSize)
        .map((card) => withMeaning(card, matchedByMeaning))
    ),
    isDone,
    continueCursor: offsetCursor(isDone, offset + pageSize),
  };
  return answer;
});
