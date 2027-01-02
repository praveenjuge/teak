import type { CardType } from "@teak/shared/constants";
import { shuffleDescends, shuffleStart } from "@teak/shared/search/shuffle";
import { Effect } from "effect";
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
import type { Doc } from "../documents/model";
import type { InvalidCursorError } from "../reads/appApi";
import type { ReadContext } from "../reads/context";
import { decodePageCursor, encodePageCursor } from "../reads/pagination";
import { cardSearchTags, cards, folderCards } from "../vault/schema";
import {
  and,
  eq,
  type Fragment,
  gte,
  inArray,
  lt,
  lte,
  sql,
} from "../vault/sqlExpr";
import { flagEquals, flagNotTrue, typeList } from "./common";
import { type KeyedRange, pageKeyed } from "./paging";
import type { VaultDoc } from "../writes/store";

type FolderCardDoc = Doc<"folderCards">;
type CardSearchTagDoc = Doc<"cardSearchTags">;

const cardKey = (card: CardDoc) => [card.savedAt, card.creationTime, card.id];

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
    card.creationTime,
    card.id,
  ],
  order,
});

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
  keyOf: (row) => [row.cardSavedAt, row.creationTime, row.id],
  order,
});

const savedBetween = (bounds?: SavedAtBounds): Fragment[] => [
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
    keyOf: (row) => [row.cardSavedAt, row.cardId, row.creationTime, row.id],
    order,
  };
};

export const takeRange = Effect.fnUntraced(function* <T extends VaultDoc>(
  ctx: Pick<ReadContext, "vault">,
  range: KeyedRange<T>,
  limit: number
): Effect.fn.Return<T[], InvalidCursorError> {
  return (yield* pageKeyed(ctx, range, { cursor: null, numItems: limit })).rows;
});

export interface ShuffleWalkOptions {
  favoritesOnly?: boolean;
  includeHidden?: boolean;
  savedAt?: SavedAtBounds;
  scope?: CardListScope;
  seed: number;
  types?: readonly CardType[];
}

interface WalkPosition {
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
    keyOf: (card) => [card.shuffleKey ?? null, card.creationTime, card.id],
    order: descends ? "desc" : "asc",
  };
};

/**
 * Where a walk resumes (`decodeShuffleWalkCursor`). A walk cursor holds its
 * seed; one for another seed, or one that doesn't hold a walk, starts the
 * walk over. A cursor the backend didn't write is refused.
 */
const decodeWalk = Effect.fnUntraced(function* (
  seed: number,
  cursor: string | null
): Effect.fn.Return<WalkPosition, InvalidCursorError> {
  const start = { segment: 0, after: null };
  const position = yield* decodePageCursor<{
    walk?: WalkPosition & { seed?: unknown };
  }>(cursor);
  const walk =
    position === null || position === "end" ? undefined : position.walk;
  if (!(
    walk &&
    walk.seed === seed &&
    Number.isInteger(walk.segment) &&
    walk.segment >= 0 &&
    walk.segment < 4 &&
    (walk.after === null || typeof walk.after === "string")
  )) {
    return start;
  }
  return { segment: walk.segment, after: walk.after };
});

export const pageShuffleWalk = Effect.fnUntraced(function* (
  ctx: Pick<ReadContext, "vault">,
  options: ShuffleWalkOptions,
  cursor: string | null,
  numItems: number
): Effect.fn.Return<
  { cards: CardDoc[]; continueCursor: string | null },
  InvalidCursorError
> {
  const position = yield* decodeWalk(options.seed, cursor);
  const segments = archiveStates(options).length * 2;
  if (position.segment >= segments) {
    return { cards: [], continueCursor: null };
  }
  const page = yield* pageKeyed(
    ctx,
    shuffleSegmentRange(options, position.segment),
    {
      cursor: position.after,
      numItems,
    }
  );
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
});
