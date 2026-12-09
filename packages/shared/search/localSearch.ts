import type { CardType } from "../constants";
import { normalizeHueFilters, normalizeVisualStyleFilters } from "../constants";
import { isCardHidden, isHiddenTagList, tagKey } from "../tags";
import { normalizeHexFilters } from "../utils/colorUtils";
import type { CreatedAtRange } from "../utils/timeSearch";
import { cardSiteHost } from "../utils/urlHost";
import { SEARCH_LOCAL_SEARCH_CACHE_LIMIT } from "./constants";
import {
  type ExpressionCard,
  expressionFolderNames,
  expressionHasWords,
  expressionReadsImageText,
  expressionRevealTags,
  expressionWantsArchived,
  matchesExpression,
} from "./expression";
import {
  matchesDoneState,
  matchesImageText,
  matchesPriceBounds,
  matchesSearchPhrases,
  parseSearchQuery,
} from "./qualifiers";
import { buildCardSearchText } from "./searchText";
import { type CardListSort, keepsServerOrder, savedAtOf } from "./sort";
import { tokenizeSearchInput } from "./tokenization";
import { matchesVisualFilters } from "./visualFilters";

// Search on the device, over the cards an app already holds, as `/v1`
// lists them: the web's search box answers from them while the server's
// answer is on its way.

export interface LocalSearchFilters {
  createdAtRange?: CreatedAtRange;
  favoritesOnly?: boolean;
  hexFilters?: string[];
  hueFilters?: string[];
  searchTerms?: string;
  showArchivedOnly?: boolean;
  showTrashOnly?: boolean;
  sort?: CardListSort;
  styleFilters?: string[];
  tag?: string;
  /**
   * The server already matched these cards to these words. A card with
   * text the client doesn't have (text inside its file, its highlights, or a transcript or
   * image text a list leaves out) and a card the server marks
   * `matchedByMeaning`, which matched the search's meaning rather than its
   * words, don't have their words and phrases checked again, and a card
   * whose image text was left out keeps its `text:` match; every other card,
   * and every other filter, still is.
   */
  textMatchedByServer?: boolean;
  types?: CardType[];
}

/** A card as a `/v1` list gives it, with the fields search reads. */
export interface LocalSearchCard {
  aiSummary?: string | null;
  aiTags: string[];
  aiTranscript?: string | null;
  colorHexes?: string[];
  colorHues?: string[];
  completedAt?: number | null;
  content?: string;
  createdAt: number;
  hasFileText?: boolean;
  hasOcrText?: boolean;
  hasTranscript?: boolean;
  highlightCount?: number;
  id: string;
  isArchived: boolean;
  isDeleted?: boolean;
  isFavorited: boolean;
  isHidden?: boolean;
  isPinned?: boolean;
  linkCategory?: string | null;
  linkPrice?: { amount: number } | null;
  matchedByMeaning?: boolean;
  metadataDescription?: string | null;
  metadataTitle?: string | null;
  notes?: string | null;
  savedAt?: number;
  sourceUrl?: string | null;
  tags: string[];
  type: CardType;
  updatedAt: number;
  url?: string | null;
  visualStyles?: string[];
}

// A list leaves out a card's image text, so only the server can match it.
const lacksOcrText = (card: LocalSearchCard) => card.hasOcrText === true;

// Highlights are search text too, and a list leaves them out.
const lacksMatchedText = (card: LocalSearchCard) =>
  card.hasFileText === true ||
  (card.highlightCount ?? 0) > 0 ||
  card.matchedByMeaning === true ||
  (card.hasTranscript === true && !card.aiTranscript) ||
  lacksOcrText(card);

export const tokenizeSearchQuery = (query: string) =>
  tokenizeSearchInput(query).map((term) => term.toLowerCase());

/** The fields the server's qualifiers read, in the server's shape. */
const expressionCardOf = (card: LocalSearchCard): ExpressionCard => ({
  completedAt: card.completedAt ?? undefined,
  isArchived: card.isArchived,
  isFavorited: card.isFavorited,
  metadata: {
    linkCategory: {
      category: card.linkCategory ?? undefined,
      price: card.linkPrice ? { amount: card.linkPrice.amount } : undefined,
    },
  },
  pinPosition: card.isPinned ? 0 : undefined,
  type: card.type,
});

// Cards from a query result are never mutated (an edit arrives as a new
// object), so each card's text is built once rather than on every keystroke.
const fieldTextCache = new WeakMap<LocalSearchCard, string>();
const searchableTextCache = new WeakMap<LocalSearchCard, string>();

/** The server's search text for a card: each field on its own line. */
const cardFieldText = (card: LocalSearchCard) => {
  let text = fieldTextCache.get(card);
  if (text === undefined) {
    text = buildCardSearchText(
      {
        aiSummary: card.aiSummary ?? undefined,
        aiTags: card.aiTags,
        content: card.content,
        metadataDescription: card.metadataDescription ?? undefined,
        metadataTitle: card.metadataTitle ?? undefined,
        notes: card.notes ?? undefined,
        tags: card.tags,
      },
      undefined,
      card.aiTranscript ?? undefined
    );
    fieldTextCache.set(card, text);
  }
  return text;
};

export const buildSearchableText = (card: LocalSearchCard) => {
  let text = searchableTextCache.get(card);
  if (text === undefined) {
    text = cardFieldText(card).toLowerCase();
    searchableTextCache.set(card, text);
  }
  return text;
};

const tagKeysCache = new WeakMap<LocalSearchCard, Set<string>>();

const buildTagKeys = (card: LocalSearchCard) => {
  let keys = tagKeysCache.get(card);
  if (keys === undefined) {
    keys = new Set([...card.tags, ...card.aiTags].map(tagKey));
    tagKeysCache.set(card, keys);
  }
  return keys;
};

/**
 * Newest or oldest by when each card was last saved, then by when it was
 * made, then by id, so cards saved the same moment keep one order.
 */
const compareBySavedAt = (
  left: LocalSearchCard,
  right: LocalSearchCard,
  sort: CardListSort
) => {
  const byDate =
    savedAtOf(left) - savedAtOf(right) ||
    left.createdAt - right.createdAt ||
    left.id.localeCompare(right.id);
  return sort === "oldest" ? byDate : -byDate;
};

export const filterLocalCards = <Card extends LocalSearchCard>(
  cards: Card[],
  {
    searchTerms = "",
    types,
    styleFilters,
    hueFilters,
    hexFilters,
    favoritesOnly = false,
    showTrashOnly = false,
    showArchivedOnly = false,
    createdAtRange,
    sort = "newest",
    tag,
    textMatchedByServer = false,
  }: LocalSearchFilters
): Card[] => {
  const parsed = parseSearchQuery(searchTerms);
  const terms = tokenizeSearchQuery(parsed.terms.join(" "));
  const tagKeys = [tagKey(tag ?? ""), ...parsed.tags].filter(Boolean);
  const revealsHidden = isHiddenTagList(tagKeys);
  const { expression } = parsed;
  const revealTags = revealsHidden ? [] : expressionRevealTags(expression);
  const archivedOnly = showArchivedOnly || parsed.archived;
  const includesArchived = !archivedOnly && expressionWantsArchived(expression);
  // The client can't tell which folder a name means, so a card the server
  // matched keeps the server's answer, and a cached card never matches.
  const expressionUsesFolders = expressionFolderNames(expression).length > 0;
  const expressionReadsWords = expressionHasWords(expression);
  const expressionReadsOcr = expressionReadsImageText(expression);
  const normalizedStyles = normalizeVisualStyleFilters(styleFilters);
  const normalizedHues = normalizeHueFilters(hueFilters);
  const normalizedHexes = normalizeHexFilters(hexFilters).normalized;

  return cards
    .filter((card) => {
      const cardTags = buildTagKeys(card);
      if (
        isCardHidden(card) &&
        !(
          revealsHidden ||
          revealTags.some((revealTag) => cardTags.has(tagKey(revealTag)))
        )
      ) {
        return false;
      }
      if (showTrashOnly) {
        if (card.isDeleted !== true) {
          return false;
        }
        if (parsed.archived && card.isArchived !== true) {
          return false;
        }
      } else if (
        card.isDeleted ||
        !(includesArchived || (card.isArchived === true) === archivedOnly)
      ) {
        return false;
      }

      if (types && types.length > 0 && !types.includes(card.type)) {
        return false;
      }
      if (parsed.types.length > 0 && !parsed.types.includes(card.type)) {
        return false;
      }
      if (
        !(
          (textMatchedByServer && lacksOcrText(card)) ||
          matchesImageText(undefined, parsed.ocrTexts)
        )
      ) {
        return false;
      }
      const expressionCard = expressionCardOf(card);
      if (!matchesDoneState(expressionCard, parsed)) {
        return false;
      }
      if (
        parsed.prices.length > 0 &&
        !(
          card.type === "link" &&
          matchesPriceBounds(card.linkPrice?.amount, parsed.prices)
        )
      ) {
        return false;
      }

      if (!tagKeys.every((key) => cardTags.has(key))) {
        return false;
      }

      const host = cardSiteHost(card);
      if (parsed.sites.length > 0 && !(host && parsed.sites.includes(host))) {
        return false;
      }

      if (
        !matchesVisualFilters(card, {
          styleFilters: normalizedStyles,
          hueFilters: normalizedHues,
          hexFilters: normalizedHexes,
        })
      ) {
        return false;
      }

      if ((favoritesOnly || parsed.favorite) && card.isFavorited !== true) {
        return false;
      }
      if (parsed.pinned && card.isPinned !== true) {
        return false;
      }

      // Date words bound when the card was last saved.
      if (
        createdAtRange &&
        (savedAtOf(card) < createdAtRange.start ||
          savedAtOf(card) >= createdAtRange.end)
      ) {
        return false;
      }

      if (
        (textMatchedByServer && lacksMatchedText(card)) ||
        (terms.length === 0 && parsed.phrases.length === 0 && !expression)
      ) {
        return true;
      }
      // Words or image text in an expression can't be checked against text
      // the cache doesn't hold, so such a card waits for the server's answer.
      if (
        (expressionReadsWords && lacksMatchedText(card)) ||
        (expressionReadsOcr && lacksOcrText(card))
      ) {
        return false;
      }

      const searchableText = buildSearchableText(card);
      // A phrase never spans two fields, as on the server.
      const fieldText = cardFieldText(card);
      return (
        terms.every((term) => searchableText.includes(term)) &&
        (parsed.phrases.length === 0 ||
          matchesSearchPhrases(fieldText, parsed.phrases)) &&
        (!expression ||
          (expressionUsesFolders
            ? textMatchedByServer
            : matchesExpression(
                expression,
                expressionCard,
                fieldText,
                {
                  folder: () => false,
                  hasTag: (tag) => cardTags.has(tagKey(tag)),
                  host,
                },
                isCardHidden(card) && !revealsHidden
              )))
      );
    })
    .sort((a, b) =>
      keepsServerOrder(sort) ? 0 : compareBySavedAt(a, b, sort)
    );
};

export function mergeCardsIntoLocalSearchCache<Card extends LocalSearchCard>(
  previousCards: Card[],
  incomingCards: Card[],
  cacheLimit = SEARCH_LOCAL_SEARCH_CACHE_LIMIT
) {
  if (incomingCards.length === 0) {
    return previousCards;
  }

  const cacheById = new Map(previousCards.map((card) => [card.id, card]));
  let changed = false;

  for (const card of incomingCards) {
    const existing = cacheById.get(card.id);
    if (!existing || existing.updatedAt !== card.updatedAt) {
      cacheById.set(card.id, card);
      changed = true;
    }
  }

  if (!changed) {
    return previousCards;
  }

  const merged = Array.from(cacheById.values());
  if (merged.length <= cacheLimit) {
    return merged;
  }

  return merged
    .sort((a, b) => savedAtOf(b) - savedAtOf(a))
    .slice(0, cacheLimit);
}

export function pruneCardsMissingFromRemote<Card extends LocalSearchCard>(
  cachedCards: Card[],
  previousRemoteIds: ReadonlySet<string>,
  nextRemoteCards: Card[]
) {
  if (previousRemoteIds.size === 0 || cachedCards.length === 0) {
    return cachedCards;
  }

  const nextRemoteIds = new Set<string>(nextRemoteCards.map((card) => card.id));
  const pruned = cachedCards.filter(
    (card) => !previousRemoteIds.has(card.id) || nextRemoteIds.has(card.id)
  );

  return pruned.length === cachedCards.length ? cachedCards : pruned;
}

export function mergeLocalAndRemoteSearchResults<Card extends LocalSearchCard>(
  remoteCards: Card[],
  localSearchResults: Card[],
  hasActiveSearch: boolean,
  sort?: CardListSort
) {
  if (keepsServerOrder(sort)) {
    if (!hasActiveSearch || localSearchResults.length === 0) {
      return remoteCards;
    }
    const remoteIds = new Set(remoteCards.map((card) => card.id));
    return [
      ...remoteCards,
      ...localSearchResults.filter((card) => !remoteIds.has(card.id)),
    ];
  }
  const ordered = (cards: Card[]) =>
    sort
      ? [...cards].sort((left, right) => compareBySavedAt(left, right, sort))
      : cards;

  if (!hasActiveSearch) {
    return ordered(remoteCards);
  }

  if (remoteCards.length === 0) {
    return ordered(localSearchResults);
  }

  if (localSearchResults.length === 0) {
    return ordered(remoteCards);
  }

  const localIds = new Set(localSearchResults.map((card) => card.id));
  const merged = [...localSearchResults];

  for (const card of remoteCards) {
    if (!localIds.has(card.id)) {
      merged.push(card);
    }
  }

  return ordered(merged);
}
