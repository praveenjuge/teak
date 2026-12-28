import { buildCardSearchText } from "@teak/shared/search/searchText";
import { isCardHidden } from "@teak/shared/cards/tags";
import { cardSiteHost } from "@teak/shared/utils/urlHost";
import { Effect } from "effect";
import { SEARCH_PREFIX_MAX_BYTES } from "../../../storage/documentText";
import type { ReadContext } from "../../reads/context";
import type { V1Error } from "../../reads/v1/envelope";
import {
  type ArchivedFilter,
  cardListScope,
  loadCardMap,
} from "../../search/common";
import {
  type CardSearchDocument,
  SEARCH_INDEX_RESULT_LIMIT,
  searchDocuments,
  searchTextContents,
} from "../../search/fts";
import type { CardDoc } from "../finish";
import { scopeArchivedMatch } from "./cardFilters";
import { invalidInput } from "./cardParams";

// Keyword and image-text search for `/v1/cards` with read budgets: a search
// reads at most 4,096 search documents across its type groups, each read at
// most 1,024 (the search result cap), and a read that fills its cap without enough matches can't prove it
// saw them all, so it answers "too broad". App search leaves the budgets
// out; the public API's answers depend on them, so they are kept here, on
// app search's FTS5 reads (src/backend/search/fts.ts).

export const searchTooBroad = () =>
  invalidInput("Search is too broad. Add a type or date filter.");

export interface ScanBudget {
  hitSearchLimit?: boolean;
  remaining: number;
  textRemaining?: number;
}

export interface BudgetedSearch {
  archived?: ArchivedFilter;
  includeHidden?: boolean;
  isDeleted?: true;
  isFavorited?: boolean;
  limit: number;
  resultFilter: (card: CardDoc, searchableText: string) => boolean;
  scanBudget: ScanBudget;
  searchQuery: string;
  type?: CardDoc["type"];
  urlHost?: string;
  userId: string;
}

const FILE_TEXT_SEARCH_LIMIT = (4 * 1024 * 1024) / SEARCH_PREFIX_MAX_BYTES;

const TEXT_KIND_BY_CARD_TYPE: Partial<Record<string, "article" | "document">> =
  { document: "document", link: "article" };

const archiveOf = (args: Pick<BudgetedSearch, "archived" | "isDeleted">) =>
  scopeArchivedMatch(cardListScope(args.archived, args.isDeleted === true));

const indexFilters = (args: BudgetedSearch) => ({
  userId: args.userId,
  isDeleted: args.isDeleted,
  archived: archiveOf(args),
  type: args.type,
  isFavorited: args.isFavorited,
  urlHost: args.urlHost,
  includeHidden: args.includeHidden,
});

const matchesIndexFilters = (card: CardDoc, args: BudgetedSearch): boolean => {
  const archived = archiveOf(args);
  return (
    (args.includeHidden || !isCardHidden(card)) &&
    card.isDeleted === args.isDeleted &&
    (archived === "any" ||
      (card.isArchived === true ? true : undefined) === archived) &&
    (args.type === undefined || card.type === args.type) &&
    (args.isFavorited === undefined ||
      card.isFavorited === (args.isFavorited ? true : undefined)) &&
    (args.urlHost === undefined ||
      (cardSiteHost(card) ?? undefined) === args.urlHost)
  );
};

interface Found {
  cards: Map<string, CardDoc>;
  matchLimit: number;
}

const keepSearchDocuments = Effect.fnUntraced(function* (
  ctx: Pick<ReadContext, "vault">,
  args: BudgetedSearch,
  read: (limit: number) => Effect.Effect<CardSearchDocument[]>
): Effect.fn.Return<Found, V1Error> {
  const found = new Map<string, CardDoc>();
  const matchLimit = Math.min(
    SEARCH_INDEX_RESULT_LIMIT,
    Math.max(1, args.limit)
  );
  const budget = args.scanBudget;
  const sourceLimit = Math.min(SEARCH_INDEX_RESULT_LIMIT, budget.remaining);
  if (sourceLimit <= 0) {
    return yield* Effect.fail(searchTooBroad());
  }
  const documents = yield* read(sourceLimit);
  budget.remaining -= documents.length;
  if (documents.length === sourceLimit) {
    budget.hitSearchLimit = true;
  }
  const loaded = yield* loadCardMap(
    ctx,
    documents.map((document) => document.cardId)
  );
  for (const document of documents) {
    if (found.size >= matchLimit) {
      break;
    }
    const card = loaded.get(document.cardId);
    if (
      card &&
      (args.includeHidden || !isCardHidden(card)) &&
      args.resultFilter(card, document.searchableText)
    ) {
      found.set(card.id, card);
    }
  }
  // The 1,024-result cap is reached before the read can tell the matches
  // ran out, so a full read short of the matches it wanted can't prove it saw
  // them all.
  if (documents.length === sourceLimit && found.size < matchLimit) {
    return yield* Effect.fail(searchTooBroad());
  }
  return { cards: found, matchLimit };
});

const addCardsFoundByFileText = Effect.fnUntraced(function* (
  ctx: Pick<ReadContext, "vault">,
  args: BudgetedSearch,
  found: Found
) {
  const kind = TEXT_KIND_BY_CARD_TYPE[args.type ?? ""];
  if (args.type !== undefined && !kind) {
    return;
  }
  const textLimit = args.scanBudget.textRemaining ?? FILE_TEXT_SEARCH_LIMIT;
  if (textLimit <= 0) {
    return;
  }
  const rows = yield* searchTextContents(
    ctx,
    args.searchQuery,
    { userId: args.userId, kind },
    textLimit
  );
  args.scanBudget.textRemaining = textLimit - rows.length;
  const fresh = rows.filter((row) => !found.cards.has(row.cardId));
  const loaded = yield* loadCardMap(
    ctx,
    fresh.map((row) => row.cardId)
  );
  for (const row of fresh) {
    if (found.cards.size >= found.matchLimit) {
      return;
    }
    const card = loaded.get(row.cardId);
    if (!card || found.cards.has(card.id)) {
      continue;
    }
    const searchableText = buildCardSearchText(card, row.text);
    if (
      matchesIndexFilters(card, args) &&
      args.resultFilter(card, searchableText)
    ) {
      found.cards.set(card.id, card);
    }
  }
});

export const searchCardsByDocument = Effect.fnUntraced(function* (
  ctx: Pick<ReadContext, "vault">,
  args: BudgetedSearch
): Effect.fn.Return<CardDoc[], V1Error> {
  const found = yield* keepSearchDocuments(ctx, args, (limit) =>
    searchDocuments(
      ctx,
      "searchableText",
      args.searchQuery,
      indexFilters(args),
      limit
    )
  );
  if (found.cards.size < found.matchLimit) {
    yield* addCardsFoundByFileText(ctx, args, found);
  }
  return [...found.cards.values()];
});

export const searchCardsByOcrText = Effect.fnUntraced(function* (
  ctx: Pick<ReadContext, "vault">,
  args: BudgetedSearch
): Effect.fn.Return<CardDoc[], V1Error> {
  return [
    ...(yield* keepSearchDocuments(ctx, args, (limit) =>
      searchDocuments(
        ctx,
        "ocrText",
        args.searchQuery,
        indexFilters(args),
        limit
      )
    )).cards.values(),
  ];
});
