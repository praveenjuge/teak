import type { CardType } from "@teak/shared/constants";
import type { SearchQuickCommand } from "@teak/shared/search/constants";
import {
  expressionFolderNames,
  expressionHasWords,
  expressionRevealTags,
  expressionWantsArchived,
  matchesExpression,
} from "@teak/shared/search/expression";
import { foldSearchText } from "@teak/shared/search/foldText";
import { holdsSearchWords } from "@teak/shared/search/wordForms";
import {
  combineSearchQueries,
  matchesDoneState,
  matchesImageText,
  matchesPriceBounds,
  matchesSearchPhrases,
  type ParsedSearchQuery,
  type PriceBound,
  type SearchExpression,
} from "@teak/shared/search/qualifiers";
import { buildCardSearchText } from "@teak/shared/search/searchText";
import { tokenizeSearchInput } from "@teak/shared/search/tokenization";
import { isCardHidden, isHiddenTagList, tagKey } from "@teak/shared/cards/tags";
import { cardUrlHost } from "@teak/shared/utils/urlHost";
import { Effect } from "effect";
import { SEARCH_PREFIX_MAX_BYTES } from "../../storage/documentText";
import type { CardDoc } from "../cards/finish";
import type { CardListScope } from "../cards/list";
import type { Doc } from "../documents/model";
import type { ReadContext } from "../reads/context";
import { cardSearchDocuments, folders } from "../vault/schema";
import { vaultDocument, vaultDocuments } from "../vault/vaultSql";
import type { ArchivedFilter } from "./common";

type FolderDoc = Doc<"folders">;
type SearchDocument = Doc<"cardSearchDocuments">;

export interface QuickCommandList {
  favoritesOnly: boolean | undefined;
  list: { favoritesOnly?: true; scope?: CardListScope };
}

export const quickCommandList = (
  command: NonNullable<SearchQuickCommand>,
  favoritesOnly: boolean | undefined
): QuickCommandList =>
  command === "favorites"
    ? { list: { favoritesOnly: true }, favoritesOnly: true }
    : { list: { scope: command }, favoritesOnly };

const EXPRESSION_TEXT_READ_BUDGET_CHARS = 2 * 1024 * 1024;

export const expressionTextReader = (
  ctx: Pick<ReadContext, "vault">,
  expression: SearchExpression | undefined
) => {
  const readsWords = expressionHasWords(expression);
  let remaining = EXPRESSION_TEXT_READ_BUDGET_CHARS;
  return Effect.fnUntraced(function* (
    card: CardDoc
  ): Effect.fn.Return<string | undefined> {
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
    return (yield* readSearchDocument(ctx, card.id))?.searchableText;
  });
};

export const readSearchDocument = (
  ctx: Pick<ReadContext, "vault">,
  cardId: string
): Effect.Effect<SearchDocument | null> =>
  vaultDocument<SearchDocument>(
    ctx.vault,
    cardSearchDocuments,
    ctx.vault.sql`WHERE card_id = ${cardId} LIMIT 1`
  );

export const cardHasTag = (card: CardDoc, key: string) =>
  [...(card.tags ?? []), ...(card.aiTags ?? [])].some(
    (cardTag) => tagKey(cardTag) === key
  );

export interface CardSearchFilter {
  archivedInTrash: boolean;
  done: boolean;
  expression?: SearchExpression;
  expressionFolders?: ReadonlyMap<string, string | null>;
  favoritesOnly: boolean;
  folderIds: readonly string[];
  gone: boolean;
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
    !(filter.pinned && card.pinPosition === undefined) &&
    !(filter.gone && card.goneAt === undefined);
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

export const readLiveFolder = Effect.fnUntraced(function* (
  ctx: Pick<ReadContext, "vault">,
  folderId: string
): Effect.fn.Return<FolderDoc | null> {
  const folder = yield* vaultDocument<FolderDoc>(
    ctx.vault,
    folders,
    ctx.vault.sql`WHERE id = ${folderId} LIMIT 1`
  );
  return folder && folder.deletingAt === undefined ? folder : null;
});

export const resolveFolderNames = Effect.fnUntraced(function* (
  ctx: Pick<ReadContext, "vault">,
  nameKeys: readonly string[]
): Effect.fn.Return<string[] | null> {
  const folderIds: string[] = [];
  for (const nameKey of nameKeys) {
    const live = (yield* vaultDocuments<FolderDoc>(
      ctx.vault,
      folders,
      ctx.vault.sql`WHERE name_key = ${nameKey} ORDER BY creation_time, id`
    )).find((folder) => folder.deletingAt === undefined);
    if (!live || live.kind === "smart") {
      return null;
    }
    folderIds.push(live.id);
  }
  return folderIds;
});

const resolveExpressionFolders = Effect.fnUntraced(function* (
  ctx: Pick<ReadContext, "vault">,
  expression: SearchExpression | undefined
): Effect.fn.Return<Map<string, string | null>> {
  const named = new Map<string, string | null>();
  for (const name of expressionFolderNames(expression)) {
    named.set(name, (yield* resolveFolderNames(ctx, [name]))?.[0] ?? null);
  }
  return named;
});

export const expandFolderSearch = Effect.fnUntraced(function* (
  ctx: Pick<ReadContext, "vault">,
  folderId: string | undefined,
  searchQuery: string,
  folderQuery?: string
): Effect.fn.Return<{ folderId?: string; searchQuery: string } | null> {
  if (!folderId) {
    return { searchQuery };
  }
  const folder = yield* readLiveFolder(ctx, folderId);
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
});

export const narrowTypesForQuery = (
  parsed: Pick<
    ParsedSearchQuery,
    "done" | "gone" | "prices" | "similarity" | "todo" | "types"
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
  if (parsed.prices.length > 0 || parsed.done || parsed.todo || parsed.gone) {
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

export const resolveSearch = Effect.fnUntraced(function* (
  ctx: Pick<ReadContext, "vault">,
  parsed: ParsedSearchQuery,
  view: SearchViewFilters
): Effect.fn.Return<ResolvedSearch | null> {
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
    const folder = yield* readLiveFolder(ctx, view.folderId);
    if (!folder) {
      return null;
    }
    folderIds.push(folder.id);
  }
  const named = yield* resolveFolderNames(ctx, parsed.folders);
  if (!named) {
    return null;
  }
  for (const folderId of named) {
    if (!folderIds.includes(folderId)) {
      folderIds.push(folderId);
    }
  }
  const expressionFolders = yield* resolveExpressionFolders(ctx, expression);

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
    gone: parsed.gone,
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
    matchesCardSearch(card, filter, searchableText);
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
    !parsed.gone &&
    !parsed.pinned;
  const matchesDocument = (document: SearchDocument) =>
    (includeHidden || document.isHidden !== true) &&
    (!archivedInTrash || document.isArchived === true) &&
    (!types || types.includes(document.type)) &&
    (!favoritesOnly || document.isFavorited === true) &&
    (sites.length === 0 ||
      (document.urlHost !== undefined && sites.includes(document.urlHost))) &&
    matchesSearchPhrases(document.searchableText, phrases);

  const words = tokenizeSearchInput(parsed.terms.join(" ")).map(foldSearchText);
  const matchesWords = (searchableText: string) => {
    const text = foldSearchText(searchableText);
    return holdsSearchWords(text, words) && matchesSearchPhrases(text, phrases);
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
      parsed.gone ||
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
});
