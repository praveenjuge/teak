import { SEARCH_PREFIX_MAX_BYTES } from "@teak/shared/documentText";
import { buildCardSearchText } from "@teak/shared/search/searchText";
import {
  SEMANTIC_FALLBACK_MIN_SCORE,
  SEMANTIC_MIN_SCORE,
} from "@teak/shared/search/semantic";
import { isCardHidden } from "@teak/shared/tags";
import { cardSiteHost } from "@teak/shared/utils/urlHost";
import { Effect } from "effect";
import { type CardDoc, readCardTranscript } from "../cards/finish";
import { scopeArchived } from "../cards/list";
import { ReadError } from "../reads/appApi";
import type { ReadContext } from "../reads/context";
import type { SemanticRanking } from "./caches";
import {
  type ArchivedFilter,
  cardListScope,
  cardSavedAt,
  loadCardMap,
} from "./common";
import {
  type CardSearchDocument,
  SEARCH_INDEX_RESULT_LIMIT,
  type SearchDocumentFilters,
  searchDocuments,
  searchTextContents,
} from "./fts";

// Keyword and meaning reads behind search: search documents found by their
// text, cards found by their
// file's or article's text, and cards a cached meaning ranking names.
// A search reads up to the index's 1,024 results; when it reads them all and
// fewer cards than it wants pass its filters, it can't tell whether more
// would, and fails "too broad".

const SEARCH_TOO_BROAD = "search_too_broad";

export const searchTooBroad = () =>
  new ReadError({
    code: "INVALID_INPUT",
    message: "Search is too broad. Add a type or date filter.",
    reason: SEARCH_TOO_BROAD,
  });

export const isSearchTooBroad = (error: unknown): boolean =>
  error instanceof ReadError &&
  (error.data as { reason?: unknown } | null)?.reason === SEARCH_TOO_BROAD;

export interface DocumentSearchArgs {
  archived?: ArchivedFilter;
  includeHidden?: boolean;
  isDeleted?: boolean;
  isFavorited?: boolean;
  limit: number;
  resultFilter?: (card: CardDoc, searchableText: string) => boolean;
  searchQuery: string;
  searchTexts?: Map<string, string>;
  type?: string;
  urlHost?: string;
  userId: string;
}

type ArchiveMatch = true | undefined | "any";

const archiveMatch = (
  args: Pick<DocumentSearchArgs, "archived" | "isDeleted">
) => scopeArchived(cardListScope(args.archived, args.isDeleted === true));

const indexFilters = (
  args: DocumentSearchArgs,
  archived: ArchiveMatch
): SearchDocumentFilters => ({
  userId: args.userId,
  isDeleted: args.isDeleted,
  archived,
  type: args.type,
  isFavorited: args.isFavorited,
  urlHost: args.urlHost,
  includeHidden: args.includeHidden,
});

const matchLimitOf = (limit: number) =>
  Math.min(SEARCH_INDEX_RESULT_LIMIT, Math.max(1, limit));

const keepSearchDocuments = Effect.fnUntraced(function* (
  ctx: Pick<ReadContext, "vault">,
  args: DocumentSearchArgs,
  documents: CardSearchDocument[]
) {
  const cardsById = new Map<string, CardDoc>();
  const matchLimit = matchLimitOf(args.limit);
  const loaded = yield* loadCardMap(
    ctx,
    documents.map((document) => document.cardId)
  );
  for (const document of documents) {
    if (cardsById.size >= matchLimit) {
      break;
    }
    const card = loaded.get(document.cardId);
    if (
      card &&
      (args.includeHidden || !isCardHidden(card)) &&
      (!args.resultFilter || args.resultFilter(card, document.searchableText))
    ) {
      cardsById.set(card._id, card);
      args.searchTexts?.set(card._id, document.searchableText);
    }
  }
  // The 1,024-result cap is checked before probing exhaustion, so a
  // saturated search can't prove every match was examined.
  if (
    documents.length === SEARCH_INDEX_RESULT_LIMIT &&
    cardsById.size < matchLimit
  ) {
    return yield* Effect.fail(searchTooBroad());
  }
  return { cardsById, matchLimit };
});

export const searchCardsByDocument = Effect.fnUntraced(function* (
  ctx: Pick<ReadContext, "vault">,
  args: DocumentSearchArgs
): Effect.fn.Return<CardDoc[], ReadError> {
  const archived = archiveMatch(args);
  const found = yield* keepSearchDocuments(
    ctx,
    args,
    yield* searchDocuments(
      ctx,
      "searchableText",
      args.searchQuery,
      indexFilters(args, archived),
      SEARCH_INDEX_RESULT_LIMIT
    )
  );
  if (found.cardsById.size < found.matchLimit) {
    yield* addCardsFoundByFileText(ctx, args, archived, {
      has: (cardId) => found.cardsById.has(cardId),
      wanted: () => found.matchLimit - found.cardsById.size,
      add: (card, searchableText) => {
        found.cardsById.set(card._id, card);
        args.searchTexts?.set(card._id, searchableText);
      },
    });
  }
  return Array.from(found.cardsById.values());
});

export interface SearchCandidate {
  card?: CardDoc;
  cardId: string;
  creationTime: number;
  document?: CardSearchDocument;
  savedAt: number;
  searchableText: string;
}

export const searchCandidateOf = (
  card: CardDoc,
  searchableText = ""
): SearchCandidate => ({
  card,
  cardId: card._id,
  creationTime: card._creationTime,
  savedAt: cardSavedAt(card),
  searchableText,
});

export const searchCandidatesByDocument = Effect.fnUntraced(function* (
  ctx: Pick<ReadContext, "vault">,
  args: Omit<DocumentSearchArgs, "searchTexts"> & {
    keepDocument?: (document: CardSearchDocument, savedAt: number) => boolean;
  }
): Effect.fn.Return<SearchCandidate[], ReadError> {
  const archived = archiveMatch(args);
  const matchLimit = matchLimitOf(args.limit);
  const documents = yield* searchDocuments(
    ctx,
    "searchableText",
    args.searchQuery,
    indexFilters(args, archived),
    SEARCH_INDEX_RESULT_LIMIT
  );
  const found = new Map<string, SearchCandidate>();
  for (const document of documents) {
    if (found.size >= matchLimit) {
      break;
    }
    const savedAt = document.cardSavedAt;
    if (!args.keepDocument || args.keepDocument(document, savedAt)) {
      found.set(document.cardId, {
        cardId: document.cardId,
        creationTime: document.cardCreationTime,
        document,
        savedAt,
        searchableText: document.searchableText,
      });
    }
  }
  if (
    documents.length === SEARCH_INDEX_RESULT_LIMIT &&
    found.size < matchLimit
  ) {
    return yield* Effect.fail(searchTooBroad());
  }
  if (found.size < matchLimit) {
    yield* addCardsFoundByFileText(ctx, args, archived, {
      has: (cardId) => found.has(cardId),
      wanted: () => matchLimit - found.size,
      add: (card, searchableText) =>
        found.set(card._id, searchCandidateOf(card, searchableText)),
    });
  }
  return Array.from(found.values());
});

export const searchCardsByOcrText = Effect.fnUntraced(function* (
  ctx: Pick<ReadContext, "vault">,
  args: DocumentSearchArgs
): Effect.fn.Return<CardDoc[], ReadError> {
  const archived = archiveMatch(args);
  return Array.from(
    (yield* keepSearchDocuments(
      ctx,
      args,
      yield* searchDocuments(
        ctx,
        "ocrText",
        args.searchQuery,
        indexFilters(args, archived),
        SEARCH_INDEX_RESULT_LIMIT
      )
    )).cardsById.values()
  );
});

const TRANSCRIPT_SEARCH_READ_BUDGET_CHARS = 2 * 1024 * 1024;

export const movedTranscriptSearchText = (ctx: Pick<ReadContext, "vault">) => {
  let remaining = TRANSCRIPT_SEARCH_READ_BUDGET_CHARS;
  return Effect.fnUntraced(function* (
    card: CardDoc
  ): Effect.fn.Return<string | undefined> {
    const chars = card.aiTranscriptCharCount;
    if (chars === undefined || chars > remaining) {
      return;
    }
    remaining -= chars;
    return buildCardSearchText(
      card,
      undefined,
      yield* readCardTranscript(ctx, card)
    );
  });
};

const matchesSearchIndexFilters = (
  card: CardDoc,
  args: Pick<
    DocumentSearchArgs,
    "includeHidden" | "isDeleted" | "isFavorited" | "type" | "urlHost"
  >,
  archived: ArchiveMatch
): boolean =>
  (args.includeHidden || !isCardHidden(card)) &&
  card.isDeleted === args.isDeleted &&
  (archived === "any" ||
    (card.isArchived === true ? true : undefined) === archived) &&
  (args.type === undefined || card.type === args.type) &&
  (args.isFavorited === undefined ||
    card.isFavorited === (args.isFavorited ? true : undefined)) &&
  (args.urlHost === undefined ||
    (cardSiteHost(card) ?? undefined) === args.urlHost);

export const loadSemanticMatches = Effect.fnUntraced(function* (
  ctx: Pick<ReadContext, "vault">,
  args: Pick<
    DocumentSearchArgs,
    | "archived"
    | "includeHidden"
    | "isDeleted"
    | "isFavorited"
    | "type"
    | "urlHost"
    | "userId"
  >,
  ranking: SemanticRanking,
  cardsById: Pick<Map<string, CardDoc>, "has" | "set">,
  options: {
    keep: (card: CardDoc, searchableText?: string) => boolean;
    readText?: (card: CardDoc) => Effect.Effect<string | undefined>;
    withText?: boolean;
    wordsMatched: boolean;
  }
): Effect.fn.Return<{ matches: SemanticRanking; minScore: number }> {
  const archived = archiveMatch(args);
  const floor = options.wordsMatched
    ? SEMANTIC_MIN_SCORE
    : SEMANTIC_FALLBACK_MIN_SCORE;
  const wanted = ranking.filter(
    (match) => !cardsById.has(match.cardId) && match.score >= floor
  );
  const loadedById = yield* loadCardMap(
    ctx,
    wanted.map((match) => match.cardId)
  );
  const loaded = ranking.map((match) => {
    if (cardsById.has(match.cardId) || match.score < floor) {
      return null;
    }
    const card = loadedById.get(match.cardId);
    return card && matchesSearchIndexFilters(card, args, archived)
      ? card
      : null;
  });
  const readTranscript = movedTranscriptSearchText(ctx);
  const texts = yield* Effect.forEach(
    loaded,
    Effect.fnUntraced(function* (card) {
      if (!card) {
        return;
      }
      const text = options.readText ? yield* options.readText(card) : undefined;
      return (
        text ?? (options.withText ? yield* readTranscript(card) : undefined)
      );
    })
  );
  const kept = ranking.flatMap((match, index) => {
    const card = loaded[index];
    return card && options.keep(card, texts[index]) ? [{ card, match }] : [];
  });
  const minScore = kept.some(({ match }) => match.score >= SEMANTIC_MIN_SCORE)
    ? SEMANTIC_MIN_SCORE
    : floor;
  for (const { card, match } of kept) {
    if (match.score >= minScore) {
      cardsById.set(card._id, card);
    }
  }
  return {
    matches: ranking.filter((match) => cardsById.has(match.cardId)),
    minScore,
  };
});

const FILE_TEXT_SEARCH_LIMIT = (4 * 1024 * 1024) / SEARCH_PREFIX_MAX_BYTES;

const TEXT_KIND_BY_CARD_TYPE: Partial<Record<string, "article" | "document">> =
  { document: "document", link: "article" };

const addCardsFoundByFileText = Effect.fnUntraced(function* (
  ctx: Pick<ReadContext, "vault">,
  args: DocumentSearchArgs,
  archived: ArchiveMatch,
  found: {
    add: (card: CardDoc, searchableText: string) => void;
    has: (cardId: string) => boolean;
    wanted: () => number;
  }
) {
  const kind = TEXT_KIND_BY_CARD_TYPE[args.type ?? ""];
  if (args.type !== undefined && !kind) {
    return;
  }
  const rows = (yield* searchTextContents(
    ctx,
    args.searchQuery,
    { userId: args.userId, kind },
    FILE_TEXT_SEARCH_LIMIT
  )).filter((row) => !found.has(row.cardId));
  const loaded = yield* loadCardMap(
    ctx,
    rows.map((row) => row.cardId)
  );
  for (const row of rows) {
    if (found.wanted() <= 0) {
      return;
    }
    const card = loaded.get(row.cardId);
    if (!card || found.has(card._id)) {
      continue;
    }
    const searchableText = buildCardSearchText(card, row.text);
    if (
      matchesSearchIndexFilters(card, args, archived) &&
      (!args.resultFilter || args.resultFilter(card, searchableText))
    ) {
      found.add(card, searchableText);
    }
  }
});
