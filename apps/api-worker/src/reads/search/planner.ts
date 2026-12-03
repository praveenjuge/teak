import type { Doc } from "@teak/convex/_generated/dataModel";
import type { CardType } from "@teak/convex/shared/constants";
import { SEARCH_PREFIX_MAX_BYTES } from "@teak/convex/shared/documentText";
import type { SearchQuickCommand } from "@teak/convex/shared/search/constants";
import {
  expressionFolderNames,
  expressionHasWords,
  expressionRevealTags,
  expressionWantsArchived,
  matchesExpression,
} from "@teak/convex/shared/search/expression";
import {
  combineSearchQueries,
  matchesDoneState,
  matchesImageText,
  matchesPriceBounds,
  matchesSearchPhrases,
  type ParsedSearchQuery,
  type PriceBound,
  type SearchExpression,
} from "@teak/convex/shared/search/qualifiers";
import { buildCardSearchText } from "@teak/convex/shared/search/searchText";
import { tokenizeSearchInput } from "@teak/convex/shared/search/tokenization";
import {
  isCardHidden,
  isHiddenTagList,
  tagKey,
} from "@teak/convex/shared/tags";
import { cardUrlHost } from "@teak/convex/shared/utils/urlHost";
import { asc, eq } from "drizzle-orm";
import { cardSearchDocuments, folders } from "../../vault/schema";
import type { CardDoc } from "../cards/finish";
import type { CardListScope } from "../cards/list";
import type { ReadContext } from "../context";
import { documentFrom, documentsFrom } from "../documents";
import type { ArchivedFilter } from "./common";

// What a search asks of each card once its query is parsed and the folders
// and tags it names are found (`search/searchPlanner.ts` on Convex).

type FolderDoc = Doc<"folders">;
type SearchDocument = Doc<"cardSearchDocuments">;

export interface QuickCommandList {
  favoritesOnly: boolean | undefined;
  list: { favoritesOnly?: true; scope?: CardListScope };
}

/** The list a bare `favorites`, `trash` or `archive` opens. */
export const quickCommandList = (
  command: NonNullable<SearchQuickCommand>,
  favoritesOnly: boolean | undefined
): QuickCommandList =>
  command === "favorites"
    ? { list: { favoritesOnly: true }, favoritesOnly: true }
    : { list: { scope: command }, favoritesOnly };

const EXPRESSION_TEXT_READ_BUDGET_CHARS = 2 * 1024 * 1024;

/**
 * `expressionTextReader`: a card's search document text when an
 * expression checks words and the card's own fields leave some of it out.
 */
export const expressionTextReader = (
  ctx: Pick<ReadContext, "vault">,
  expression: SearchExpression | undefined
) => {
  const readsWords = expressionHasWords(expression);
  let remaining = EXPRESSION_TEXT_READ_BUDGET_CHARS;
  return (card: CardDoc): string | undefined => {
    const movedTranscript = card.aiTranscriptCharCount ?? 0;
    const fileText =
      card.hasExtractedText === true
        ? Math.min(
            SEARCH_PREFIX_MAX_BYTES,
            card.extractedTextCharCount ?? SEARCH_PREFIX_MAX_BYTES
          )
        : 0;
    const chars = fileText + movedTranscript;
    if (!readsWords || chars === 0 || chars > remaining) {
      return;
    }
    remaining -= chars;
    return readSearchDocument(ctx, card._id)?.searchableText;
  };
};

/** A card's search document, if it has one. */
export const readSearchDocument = (
  ctx: Pick<ReadContext, "vault">,
  cardId: string
): SearchDocument | null =>
  documentFrom<SearchDocument>(
    cardSearchDocuments,
    ctx.vault
      .select()
      .from(cardSearchDocuments)
      .where(eq(cardSearchDocuments.cardId, cardId))
      .limit(1)
      .values()
  );

export const cardHasTag = (card: CardDoc, key: string) =>
  [...(card.tags ?? []), ...(card.aiTags ?? [])].some(
    (cardTag) => tagKey(cardTag) === key
  );

/** What a search asks of each card (`CardSearchFilter`). */
export interface CardSearchFilter {
  archivedInTrash: boolean;
  done: boolean;
  expression?: SearchExpression;
  expressionFolders?: ReadonlyMap<string, string | null>;
  favoritesOnly: boolean;
  folderIds: readonly string[];
  ocrTexts: readonly string[];
  phrases: readonly string[];
  pinned: boolean;
  prices: readonly PriceBound[];
  revealedByTags: boolean;
  revealTags: readonly string[];
  sites: readonly string[];
  tags: readonly string[];
  todo: boolean;
  types?: readonly CardType[];
}

/** `matchesCardSearch`. */
export const matchesCardSearch = (
  card: CardDoc,
  filter: CardSearchFilter,
  searchableText?: string
): boolean => {
  const hidden = isCardHidden(card);
  const cardFolders: readonly string[] = card.folderIds ?? [];
  const host = cardUrlHost(card);
  const passes =
    !(
      (hidden &&
        !(
          filter.revealedByTags ||
          filter.revealTags.some((revealTag) => cardHasTag(card, revealTag))
        )) ||
      (filter.archivedInTrash && card.isArchived !== true) ||
      (filter.types && !filter.types.includes(card.type)) ||
      (filter.favoritesOnly && card.isFavorited !== true)
    ) &&
    filter.folderIds.every((folderId) => cardFolders.includes(folderId)) &&
    filter.tags.every((tag) => cardHasTag(card, tag)) &&
    !(filter.sites.length > 0 && !(host && filter.sites.includes(host))) &&
    matchesPriceBounds(
      card.metadata?.linkCategory?.price?.amount,
      filter.prices
    ) &&
    matchesImageText(card.aiOcrText, filter.ocrTexts) &&
    matchesDoneState(card, filter) &&
    !(filter.pinned && card.pinPosition === undefined);
  if (!passes) {
    return false;
  }
  const { expression } = filter;
  if (!(expression || filter.phrases.length > 0)) {
    return true;
  }
  const text = searchableText ?? buildCardSearchText(card);
  if (!matchesSearchPhrases(text, filter.phrases)) {
    return false;
  }
  return (
    !expression ||
    matchesExpression(
      expression,
      card,
      text,
      {
        folder: (name) => {
          const folderId = filter.expressionFolders?.get(name);
          return Boolean(folderId && cardFolders.includes(folderId));
        },
        hasTag: (tag) => cardHasTag(card, tagKey(tag)),
        host,
      },
      hidden && !filter.revealedByTags
    )
  );
};

/** One of the caller's folders by ID, unless it is being deleted. */
export const readLiveFolder = (
  ctx: Pick<ReadContext, "vault">,
  userId: string,
  folderId: string
): FolderDoc | null => {
  const folder = documentFrom<FolderDoc>(
    folders,
    ctx.vault
      .select()
      .from(folders)
      .where(eq(folders.id, folderId))
      .limit(1)
      .values()
  );
  return folder && folder.userId === userId && folder.deletingAt === undefined
    ? folder
    : null;
};

/** `resolveFolderNames`: manual folders by name key, or null for any miss. */
export const resolveFolderNames = (
  ctx: Pick<ReadContext, "vault">,
  userId: string,
  nameKeys: readonly string[]
): string[] | null => {
  const folderIds: string[] = [];
  for (const nameKey of nameKeys) {
    const live = documentsFrom<FolderDoc>(
      folders,
      ctx.vault
        .select()
        .from(folders)
        .where(eq(folders.nameKey, nameKey))
        .orderBy(asc(folders.creationTime), asc(folders.id))
        .values()
    ).find(
      (folder) => folder.userId === userId && folder.deletingAt === undefined
    );
    if (!live || live.kind === "smart") {
      return null;
    }
    folderIds.push(live._id);
  }
  return folderIds;
};

const resolveExpressionFolders = (
  ctx: Pick<ReadContext, "vault">,
  userId: string,
  expression: SearchExpression | undefined
): Map<string, string | null> => {
  const named = new Map<string, string | null>();
  for (const name of expressionFolderNames(expression)) {
    named.set(name, resolveFolderNames(ctx, userId, [name])?.[0] ?? null);
  }
  return named;
};

/** `expandFolderSearch`: a smart folder's query joins the search. */
export const expandFolderSearch = (
  ctx: Pick<ReadContext, "vault">,
  userId: string,
  folderId: string | undefined,
  searchQuery: string,
  folderQuery?: string
): { folderId?: string; searchQuery: string } | null => {
  if (!folderId) {
    return { searchQuery };
  }
  const folder = readLiveFolder(ctx, userId, folderId);
  if (!folder) {
    return null;
  }
  if (folder.kind !== "smart") {
    return { folderId, searchQuery };
  }
  const combined = combineSearchQueries(
    folderQuery ?? folder.query ?? "",
    searchQuery
  );
  return combined === null ? null : { searchQuery: combined };
};

/** `narrowTypesForQuery`: null when the query and the view exclude all. */
export const narrowTypesForQuery = (
  parsed: Pick<
    ParsedSearchQuery,
    "done" | "prices" | "similarity" | "todo" | "types"
  >,
  types: readonly CardType[] | undefined
): CardType[] | null | undefined => {
  let narrowed = types?.length ? [...types] : undefined;
  if (parsed.types.length > 0) {
    narrowed = narrowed
      ? narrowed.filter((type) => parsed.types.includes(type))
      : [...parsed.types];
    if (narrowed.length === 0) {
      return null;
    }
  }
  if (parsed.done && parsed.todo) {
    return null;
  }
  if (parsed.prices.length > 0 || parsed.done || parsed.todo) {
    if (narrowed && !narrowed.includes("link")) {
      return null;
    }
    narrowed = ["link"];
  }
  if (parsed.similarity?.kind === "mood") {
    narrowed = narrowed
      ? narrowed.filter((type) => type === "image")
      : ["image"];
    if (narrowed.length === 0) {
      return null;
    }
  }
  return narrowed;
};

export interface SearchViewFilters {
  archived: ArchivedFilter;
  favoritesOnly?: boolean;
  folderId?: string;
  tag?: string;
  trash?: boolean;
  types?: readonly CardType[];
}

export interface ResolvedSearch {
  archived: ArchivedFilter;
  favoritesOnly: boolean;
  folderIds: string[];
  hasCardFilters: boolean;
  includeHidden: boolean;
  matches: (card: CardDoc, searchableText?: string) => boolean;
  matchesDocument?: (document: SearchDocument) => boolean;
  matchesWords: (searchableText: string) => boolean;
  ocrText: string;
  phrases: string[];
  prices: PriceBound[];
  similarity: ParsedSearchQuery["similarity"];
  sites: string[];
  tags: string[];
  text: string;
  trash: boolean;
  types?: CardType[];
}

/** `resolveSearch`: null when the search can match nothing. */
export const resolveSearch = (
  ctx: Pick<ReadContext, "vault">,
  userId: string,
  parsed: ParsedSearchQuery,
  view: SearchViewFilters
): ResolvedSearch | null => {
  const trash = view.trash === true;
  const types = narrowTypesForQuery(parsed, view.types);
  if (types === null) {
    return null;
  }
  const { expression } = parsed;
  const archivedInTrash = trash && parsed.archived;
  let archived: ArchivedFilter =
    !trash && parsed.archived ? "only" : view.archived;
  if (archived === "exclude" && expressionWantsArchived(expression)) {
    archived = "include";
  }

  const folderIds: string[] = [];
  if (view.folderId) {
    const folder = readLiveFolder(ctx, userId, view.folderId);
    if (!folder) {
      return null;
    }
    folderIds.push(folder._id);
  }
  const named = resolveFolderNames(ctx, userId, parsed.folders);
  if (!named) {
    return null;
  }
  for (const folderId of named) {
    if (!folderIds.includes(folderId)) {
      folderIds.push(folderId);
    }
  }
  const expressionFolders = resolveExpressionFolders(ctx, userId, expression);

  const tags = Array.from(
    new Set([view.tag ?? "", ...parsed.tags].map(tagKey))
  ).filter(Boolean);
  const { sites, phrases, prices, ocrTexts } = parsed;
  const revealedByTags = isHiddenTagList(tags);
  const revealTags = revealedByTags ? [] : expressionRevealTags(expression);
  const includeHidden = revealedByTags || revealTags.length > 0;

  const filter: CardSearchFilter = {
    archivedInTrash,
    done: parsed.done,
    expression,
    expressionFolders,
    favoritesOnly: Boolean(view.favoritesOnly || parsed.favorite),
    folderIds,
    ocrTexts,
    phrases,
    pinned: parsed.pinned,
    prices,
    revealedByTags,
    revealTags,
    sites,
    tags,
    todo: parsed.todo,
    types,
  };
  const matches = (card: CardDoc, searchableText?: string) =>
    card.userId === userId && matchesCardSearch(card, filter, searchableText);
  const { favoritesOnly } = filter;
  const readsOnlyDocumentFields =
    !expression &&
    revealTags.length === 0 &&
    folderIds.length === 0 &&
    tags.length === 0 &&
    prices.length === 0 &&
    ocrTexts.length === 0 &&
    !parsed.done &&
    !parsed.todo &&
    !parsed.pinned;
  const matchesDocument = (document: SearchDocument) =>
    document.userId === userId &&
    (includeHidden || document.isHidden !== true) &&
    (!archivedInTrash || document.isArchived === true) &&
    (!types || types.includes(document.type)) &&
    (!favoritesOnly || document.isFavorited === true) &&
    (sites.length === 0 ||
      (document.urlHost !== undefined && sites.includes(document.urlHost))) &&
    matchesSearchPhrases(document.searchableText, phrases);

  const words = tokenizeSearchInput(parsed.terms.join(" ")).map((word) =>
    word.toLowerCase()
  );
  const matchesWords = (searchableText: string) => {
    const text = searchableText.toLowerCase();
    return (
      words.every((word) => text.includes(word)) &&
      matchesSearchPhrases(text, phrases)
    );
  };

  return {
    archived,
    favoritesOnly,
    folderIds,
    hasCardFilters:
      expression !== undefined ||
      archivedInTrash ||
      folderIds.length > 1 ||
      tags.length > 1 ||
      sites.length > 0 ||
      phrases.length > 0 ||
      prices.length > 0 ||
      ocrTexts.length > 0 ||
      parsed.done ||
      parsed.todo ||
      parsed.pinned,
    includeHidden,
    matches,
    matchesDocument: readsOnlyDocumentFields ? matchesDocument : undefined,
    matchesWords,
    ocrText: ocrTexts.join(" "),
    phrases,
    similarity: parsed.similarity ?? null,
    prices,
    sites,
    tags,
    text: parsed.text,
    trash,
    types,
  };
};
