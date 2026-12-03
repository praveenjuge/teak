import type { Doc } from "@teak/convex/_generated/dataModel";
import type { CardType } from "@teak/convex/shared/constants";
import {
  shuffleDescends,
  shuffleStart,
} from "@teak/convex/shared/search/shuffle";
import { and, eq, gte, inArray, lt, lte, type SQL, sql } from "drizzle-orm";
import { cardSearchTags, cards, folderCards } from "../../vault/schema";
import type { CardDoc } from "../cards/finish";
import {
  type CardListOptions,
  type CardListScope,
  cardListWhere,
  folderCardRowsWhere,
  keepVisible,
  type SavedAtBounds,
  scopeArchived,
  scopeDeleted,
} from "../cards/list";
import type { ReadContext } from "../context";
import { decodePageCursor, encodePageCursor } from "../pagination";
import { flagEquals, flagNotTrue, typeList } from "./common";
import { type KeyedRange, pageKeyed } from "./paging";

// The index ranges search pages through (`card/listQuery.ts` and
// `card/shuffle.ts` on Convex), each as a keyed range in Convex's order.

type FolderCardDoc = Doc<"folderCards">;
type CardSearchTagDoc = Doc<"cardSearchTags">;

const cardKey = (card: CardDoc) => [card.savedAt, card._creationTime, card._id];

/** `buildCardListQuery`: a card list, hidden cards left out unless asked. */
export const cardListRange = (
  options: CardListOptions,
  order: "asc" | "desc"
): KeyedRange<CardDoc> => ({
  table: cards,
  where: cardListWhere(options),
  columns: [cards.savedAt, cards.creationTime, cards.id],
  keyOf: cardKey,
  order,
});

/** `buildHostCardListQuery`: library or archive cards from one site. */
export const hostCardListRange = (
  options: {
    host: string;
    includeHidden?: boolean;
    savedAt?: SavedAtBounds;
    scope?: "library" | "archive";
  },
  order: "asc" | "desc"
): KeyedRange<CardDoc> => ({
  table: cards,
  where: and(
    cardListWhere({
      scope: options.scope ?? "library",
      savedAt: options.savedAt,
      includeHidden: options.includeHidden,
    }),
    eq(cards.urlHost, options.host)
  ),
  columns: [cards.urlHost, cards.savedAt, cards.creationTime, cards.id],
  keyOf: (card) => [
    card.urlHost ?? null,
    card.savedAt,
    card._creationTime,
    card._id,
  ],
  order,
});

/** `buildFolderCardListQuery`: a folder's card rows. */
export const folderCardRange = (
  options: {
    folderId: string;
    savedAt?: SavedAtBounds;
    scope?: CardListScope;
    types?: readonly CardType[];
  },
  order: "asc" | "desc"
): KeyedRange<FolderCardDoc> => ({
  table: folderCards,
  where: folderCardRowsWhere(options.folderId, options),
  columns: [folderCards.cardSavedAt, folderCards.creationTime, folderCards.id],
  keyOf: (row) => [row.cardSavedAt, row._creationTime, row._id],
  order,
});

const savedBetween = (bounds?: SavedAtBounds): SQL[] => [
  ...(bounds?.gte === undefined
    ? []
    : [gte(cardSearchTags.cardSavedAt, bounds.gte)]),
  ...(bounds?.lte === undefined
    ? []
    : [lte(cardSearchTags.cardSavedAt, bounds.lte)]),
  ...(bounds?.lte === undefined && bounds?.lt !== undefined
    ? [lt(cardSearchTags.cardSavedAt, bounds.lt)]
    : []),
];

/**
 * `buildTagCardListQuery`: the tag rows of one tag. Hidden cards are in it;
 * callers drop them.
 */
export const tagCardRange = (
  options: {
    favoritesOnly?: boolean;
    savedAt?: SavedAtBounds;
    scope?: CardListScope;
    tag: string;
    types?: readonly CardType[];
  },
  order: "asc" | "desc"
): KeyedRange<CardSearchTagDoc> => {
  const types = typeList(options.types);
  const archived = scopeArchived(options.scope);
  return {
    table: cardSearchTags,
    where: and(
      eq(cardSearchTags.tag, options.tag),
      flagEquals(cardSearchTags.isDeleted, scopeDeleted(options.scope)),
      ...(archived === "any"
        ? []
        : [flagEquals(cardSearchTags.isArchived, archived)]),
      ...(types ? [inArray(cardSearchTags.type, types)] : []),
      ...(options.favoritesOnly ? [eq(cardSearchTags.isFavorited, true)] : []),
      ...savedBetween(options.savedAt)
    ),
    columns: [
      cardSearchTags.cardSavedAt,
      cardSearchTags.cardId,
      cardSearchTags.creationTime,
      cardSearchTags.id,
    ],
    keyOf: (row) => [row.cardSavedAt, row.cardId, row._creationTime, row._id],
    order,
  };
};

/** Up to `limit` rows of a range from its start, in order. */
export const takeRange = <T>(
  ctx: Pick<ReadContext, "vault">,
  range: KeyedRange<T>,
  limit: number
): T[] => pageKeyed(ctx, range, { cursor: null, numItems: limit }).rows;

export interface ShuffleWalkOptions {
  favoritesOnly?: boolean;
  includeHidden?: boolean;
  savedAt?: SavedAtBounds;
  scope?: CardListScope;
  seed: number;
  types?: readonly CardType[];
}

interface WalkPosition {
  /** Where the segment's last page stopped, or null for its start. */
  after: string | null;
  segment: number;
}

const archiveStates = (options: ShuffleWalkOptions): (true | undefined)[] => {
  const match = scopeArchived(options.scope);
  return match === "any" ? [undefined, true] : [match];
};

const shuffleSegmentRange = (
  options: ShuffleWalkOptions,
  segment: number
): KeyedRange<CardDoc> => {
  const state = archiveStates(options)[Math.floor(segment / 2)];
  const start = shuffleStart(options.seed);
  const descends = shuffleDescends(options.seed);
  const upperRange = descends ? segment % 2 !== 0 : segment % 2 === 0;
  const types = typeList(options.types);
  const singleType = types?.length === 1 ? types[0] : undefined;
  const filteredTypes =
    options.favoritesOnly || !singleType ? types : undefined;
  const bounds = options.savedAt;
  return {
    table: cards,
    where: and(
      flagEquals(cards.isDeleted, scopeDeleted(options.scope)),
      flagEquals(cards.isArchived, state),
      ...(options.favoritesOnly ? [eq(cards.isFavorited, true)] : []),
      ...(!options.favoritesOnly && singleType
        ? [eq(cards.type, singleType)]
        : []),
      // A card without a shuffle key sorts before every key, as Convex
      // orders a missing field.
      upperRange
        ? gte(cards.shuffleKey, start)
        : sql`(${cards.shuffleKey} IS NULL OR ${cards.shuffleKey} < ${start})`,
      ...(options.includeHidden ? [] : [flagNotTrue(cards.isHidden)]),
      ...(filteredTypes ? [inArray(cards.type, filteredTypes)] : []),
      ...(bounds?.gte === undefined ? [] : [gte(cards.savedAt, bounds.gte)]),
      ...(bounds?.lte === undefined ? [] : [lte(cards.savedAt, bounds.lte)]),
      ...(bounds?.lte === undefined && bounds?.lt !== undefined
        ? [lt(cards.savedAt, bounds.lt)]
        : [])
    ),
    columns: [cards.shuffleKey, cards.creationTime, cards.id],
    keyOf: (card) => [card.shuffleKey ?? null, card._creationTime, card._id],
    order: descends ? "desc" : "asc",
  };
};

/**
 * Where a walk resumes (`decodeShuffleWalkCursor`). A walk cursor holds its
 * seed; one for another seed, or one that doesn't hold a walk, starts the
 * walk over, as on Convex. A cursor teak-api didn't write is refused.
 */
const decodeWalk = (seed: number, cursor: string | null): WalkPosition => {
  const start = { segment: 0, after: null };
  const position = decodePageCursor<{
    walk?: WalkPosition & { seed?: unknown };
  }>(cursor);
  const walk =
    position === null || position === "end" ? undefined : position.walk;
  if (
    !(
      walk &&
      walk.seed === seed &&
      Number.isInteger(walk.segment) &&
      walk.segment >= 0 &&
      walk.segment < 4 &&
      (walk.after === null || typeof walk.after === "string")
    )
  ) {
    return start;
  }
  return { segment: walk.segment, after: walk.after };
};

/**
 * `pageShuffleWalk`: the next page of a seeded walk through the cards, one
 * segment of their shuffle keys at a time. A page stays inside one segment,
 * so it can come back short with more to read, as on Convex. The cursor is
 * null once the walk ends.
 */
export const pageShuffleWalk = (
  ctx: Pick<ReadContext, "vault">,
  options: ShuffleWalkOptions,
  cursor: string | null,
  numItems: number
): { cards: CardDoc[]; continueCursor: string | null } => {
  const position = decodeWalk(options.seed, cursor);
  const segments = archiveStates(options).length * 2;
  if (position.segment >= segments) {
    return { cards: [], continueCursor: null };
  }
  const page = pageKeyed(ctx, shuffleSegmentRange(options, position.segment), {
    cursor: position.after,
    numItems,
  });
  let next: WalkPosition | null = null;
  if (!page.isDone) {
    next = { segment: position.segment, after: page.continueCursor };
  } else if (position.segment + 1 < segments) {
    next = { segment: position.segment + 1, after: null };
  }
  return {
    cards: keepVisible(page.rows, options.includeHidden),
    continueCursor: next
      ? encodePageCursor({ walk: { seed: options.seed, ...next } })
      : null,
  };
};
