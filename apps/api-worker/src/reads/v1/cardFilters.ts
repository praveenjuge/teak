import type { CardType } from "@teak/convex/shared/constants";
import type { SearchMode } from "@teak/convex/shared/publicApiContract";
import { clampPublicApiLimit } from "@teak/convex/shared/publicApiLimits";
import {
  expressionFolderNames,
  expressionRevealTags,
} from "@teak/convex/shared/search/expression";
import {
  type PriceBound,
  parseSearchQuery,
  type SearchExpression,
  type SearchSimilarity,
} from "@teak/convex/shared/search/qualifiers";
import { savedAtOf } from "@teak/convex/shared/search/sort";
import { matchesVisualFilters } from "@teak/convex/shared/search/visualFilters";
import { isHiddenTagList, tagKey } from "@teak/convex/shared/tags";
import type { CardDoc } from "../cards/finish";
import { scopeArchived } from "../cards/list";
import type { ReadContext } from "../context";
import type { SemanticRanking } from "../search/caches";
import { type ArchivedFilter, cardListScope } from "../search/common";
import { normalizeVisualFilterArgs } from "../search/filters";
import {
  type CardSearchFilter,
  expressionTextReader,
  matchesCardSearch,
  resolveFolderNames as resolveFolderNamesFor,
} from "../search/planner";
import type { MatchAnchor } from "./cardCursors";
import { invalidInput } from "./cardParams";

// Which cards a `/v1/cards` listing keeps, as `publicApi/search.ts` decides
// on Convex: the search's qualifiers, checked as app search checks them
// (`matchesCardSearch`, from src/reads/search), and the filters only the API
// takes; and the order lists and searches return cards in.

export type { SemanticRanking } from "../search/caches";
export { cardListScope } from "../search/common";

export type ApiCardSort = "newest" | "oldest";

export interface SearchOptions {
  archived?: ArchivedFilter;
  archivedInTrash?: boolean;
  createdAfter?: number;
  createdBefore?: number;
  done?: boolean;
  expression?: SearchExpression;
  expressionFolders?: ReadonlyMap<string, string | null>;
  favorited?: boolean;
  folderId?: string;
  folderIds?: string[];
  hexFilters?: string[];
  hueFilters?: string[];
  includeHidden?: boolean;
  keepSearchOrder?: boolean;
  limit?: number;
  ocrTexts?: string[];
  phrases?: string[];
  pinned?: boolean;
  prices?: PriceBound[];
  revealTags?: string[];
  searchQuery?: string;
  semantic?: { mode: SearchMode; ranking: SemanticRanking };
  showTrashOnly?: boolean;
  similarity?: { similarity: SearchSimilarity; ranking: SemanticRanking };
  sites?: string[];
  sort?: ApiCardSort;
  styleFilters?: string[];
  tag?: string;
  tags?: string[];
  todo?: boolean;
  type?: CardType;
  types?: CardType[];
}

/** Which archive state a listing reads: archived, not, or either. */
export const scopeArchivedMatch = scopeArchived;

export const normalizeSort = (value?: string): ApiCardSort =>
  value === "oldest" ? "oldest" : "newest";

/** A tag filter's key, or undefined for none. */
export const normalizeTag = (value?: string): string | undefined =>
  (value && tagKey(value)) || undefined;

const finiteOrUndefined = (value?: number) =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

type SortedCard = Pick<CardDoc, "_id" | "createdAt" | "savedAt">;

/** `sort=newest|oldest`: by saved date, then ID in code-unit order. */
export const compareCards = (
  left: SortedCard,
  right: SortedCard,
  sort: ApiCardSort
): number => {
  const leftSavedAt = savedAtOf(left);
  const rightSavedAt = savedAtOf(right);
  if (leftSavedAt === rightSavedAt) {
    if (left._id === right._id) {
      return 0;
    }
    const ascending = left._id < right._id ? -1 : 1;
    return sort === "oldest" ? ascending : -ascending;
  }
  return sort === "oldest"
    ? leftSavedAt - rightSavedAt
    : rightSavedAt - leftSavedAt;
};

export const sortCards = (list: CardDoc[], sort: ApiCardSort): CardDoc[] =>
  list.sort((left, right) => compareCards(left, right, sort));

export const isAfterMatchAnchor = (
  card: CardDoc,
  anchor: MatchAnchor,
  sort: ApiCardSort
): boolean =>
  compareCards(
    card,
    {
      _id: anchor.id as CardDoc["_id"],
      createdAt: anchor.savedAt,
      savedAt: anchor.savedAt,
    },
    sort
  ) > 0;

/** `normalizeCardsQueryOptions` (publicApi/search.ts). */
export const normalizeCardsQueryOptions = (
  args: Omit<
    SearchOptions,
    "includeHidden" | "revealTags" | "keepSearchOrder" | "semantic"
  >
): SearchOptions => {
  const tags = [
    ...new Set((args.tags ?? []).map(normalizeTag).filter(Boolean)),
  ] as string[];
  const revealedByTags = isHiddenTagList(
    [args.tag, ...tags].filter((tag): tag is string => Boolean(tag))
  );
  const revealTags = revealedByTags
    ? []
    : expressionRevealTags(args.expression);
  const visual = normalizeVisualFilterArgs(args);
  const normalized: SearchOptions = {
    archived: args.archived,
    ...(args.expression
      ? {
          expression: args.expression,
          expressionFolders: args.expressionFolders,
        }
      : {}),
    ...(revealTags.length > 0 ? { revealTags } : {}),
    archivedInTrash: args.archivedInTrash === true && args.showTrashOnly,
    folderId: args.folderId,
    folderIds: args.folderIds?.length ? args.folderIds : undefined,
    done: args.done === true || undefined,
    todo: args.todo === true || undefined,
    ocrTexts: args.ocrTexts?.length ? args.ocrTexts : undefined,
    phrases: args.phrases?.length ? args.phrases : undefined,
    prices: args.prices?.length ? args.prices : undefined,
    sites: args.sites?.length ? args.sites : undefined,
    tags: tags.length ? tags : undefined,
    includeHidden: revealedByTags || revealTags.length > 0,
    showTrashOnly: args.showTrashOnly,
    styleFilters: visual.styleFilters,
    hueFilters: visual.hueFilters,
    hexFilters: visual.hexFilters,
    createdAfter: finiteOrUndefined(args.createdAfter),
    createdBefore: finiteOrUndefined(args.createdBefore),
    favorited: args.favorited,
    limit: clampPublicApiLimit(args.limit),
    pinned: args.pinned === true || undefined,
    searchQuery: args.searchQuery?.trim() || undefined,
    sort: normalizeSort(args.sort),
    tag: normalizeTag(args.tag),
    type: args.type,
    types: args.types?.length ? args.types : undefined,
    similarity: args.similarity,
  };
  if (
    normalized.createdAfter !== undefined &&
    normalized.createdBefore !== undefined &&
    normalized.createdAfter > normalized.createdBefore
  ) {
    throw invalidInput(
      "`createdAfter` must be less than or equal to `createdBefore`"
    );
  }
  return normalized;
};

// One filter, and one text reader (so one read budget), per search.
const searchFilters = new WeakMap<SearchOptions, CardSearchFilter>();
const textReaders = new WeakMap<SearchOptions, TextReader>();

/** `searchFilterOf`: what `matchesCardSearch` checks for these options. */
const searchFilterOf = (options: SearchOptions): CardSearchFilter => {
  let filter = searchFilters.get(options);
  if (!filter) {
    const revealTags = options.revealTags ?? [];
    filter = {
      archivedInTrash: options.archivedInTrash === true,
      done: options.done === true,
      expression: options.expression,
      expressionFolders: options.expressionFolders,
      favoritesOnly: options.favorited === true,
      folderIds: [
        ...(options.folderId ? [options.folderId] : []),
        ...(options.folderIds ?? []),
      ],
      ocrTexts: options.ocrTexts ?? [],
      phrases: options.phrases ?? [],
      pinned: options.pinned === true,
      prices: options.prices ?? [],
      revealedByTags: options.includeHidden === true && revealTags.length === 0,
      revealTags,
      sites: options.sites ?? [],
      tags: [...(options.tag ? [options.tag] : []), ...(options.tags ?? [])],
      todo: options.todo === true,
      types: options.type ? [options.type] : options.types,
    };
    searchFilters.set(options, filter);
  }
  return filter;
};

/**
 * Whether a card belongs in an API listing: the search's qualifiers, and
 * the filters only the API takes (`favorited=false`, the saved-date range,
 * the archive and Trash scope, visual filters).
 */
export const matchesStructuredFilters = (
  card: CardDoc,
  options: SearchOptions,
  searchableText?: string
): boolean => {
  if (!matchesCardSearch(card, searchFilterOf(options), searchableText)) {
    return false;
  }
  if (options.favorited === false && card.isFavorited === true) {
    return false;
  }
  const savedAt = savedAtOf(card);
  if (
    (options.createdAfter !== undefined && savedAt < options.createdAfter) ||
    (options.createdBefore !== undefined && savedAt > options.createdBefore)
  ) {
    return false;
  }
  const archived = scopeArchived(
    cardListScope(options.archived, options.showTrashOnly)
  );
  if (
    archived !== "any" &&
    (card.isArchived === true) !== (archived === true)
  ) {
    return false;
  }
  return (
    Boolean(card.isDeleted) === Boolean(options.showTrashOnly) &&
    matchesVisualFilters(card, normalizeVisualFilterArgs(options))
  );
};

export type TextReader = (card: CardDoc) => string | undefined;

/** The search's text reader (`expressionTextReader`), one per search. */
export const readTextFor = (
  ctx: Pick<ReadContext, "vault">,
  options: SearchOptions
): TextReader => {
  let reader = textReaders.get(options);
  if (!reader) {
    reader = expressionTextReader(ctx, options.expression);
    textReaders.set(options, reader);
  }
  return reader;
};

export const matchesStructuredFiltersWithText = (
  ctx: Pick<ReadContext, "vault">,
  card: CardDoc,
  options: SearchOptions
): boolean =>
  matchesStructuredFilters(card, options, readTextFor(ctx, options)(card));

/** `resolveFolderNames` for the caller: manual folders, or null for a miss. */
export const resolveFolderNames = (
  ctx: Pick<ReadContext, "teakUserId" | "vault">,
  nameKeys: readonly string[]
): string[] | null =>
  resolveFolderNamesFor(ctx, ctx.teakUserId ?? "", nameKeys);

/** The expression a query holds, and the folders it names (null for none). */
export const resolveQueryExpression = (
  ctx: Pick<ReadContext, "teakUserId" | "vault">,
  text: string | undefined
): {
  expression: SearchExpression | undefined;
  expressionFolders: ReadonlyMap<string, string | null> | undefined;
} => {
  const expression = text ? parseSearchQuery(text).expression : undefined;
  if (!expression) {
    return { expression, expressionFolders: undefined };
  }
  const expressionFolders = new Map<string, string | null>();
  for (const name of expressionFolderNames(expression)) {
    expressionFolders.set(name, resolveFolderNames(ctx, [name])?.[0] ?? null);
  }
  return { expression, expressionFolders };
};
