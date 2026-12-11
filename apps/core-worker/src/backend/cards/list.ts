import type { CardType } from "@teak/shared/constants";
import { isCardHidden } from "@teak/shared/tags";
import type { ReadContext } from "../reads/context";
import { cards, folderCards } from "../vault/schema";
import {
  and,
  asc,
  desc,
  eq,
  type Fragment,
  gte,
  inArray,
  isNull,
  lt,
  lte,
  or,
  orderBy,
  sql,
  whereClause,
} from "../vault/sqlExpr";
import { vaultDocuments } from "../vault/vaultSql";
import type { CardDoc } from "./finish";

// Card lists, read with one SQLite query: newest (or oldest) saved first,
// then by creation time and ID to break ties.

export type CardListScope =
  | "library"
  | "archive"
  | "libraryAndArchive"
  | "trash";

/** Bounds on a card's `savedAt` (`cardSavedAt` on folder and tag rows). */
export interface SavedAtBounds {
  gte?: number;
  lt?: number;
  lte?: number;
}

export interface CardListOptions {
  favoritesOnly?: boolean;
  /** Keeps cards flagged hidden; callers still drop tag-hidden ones. */
  includeHidden?: boolean;
  savedAt?: SavedAtBounds;
  scope?: CardListScope;
  types?: readonly CardType[];
}

/** Which archive state a scope reads: archived, not archived, or both. */
export const scopeArchived = (scope: CardListScope = "library") => {
  if (scope === "trash" || scope === "libraryAndArchive") {
    return "any" as const;
  }
  return scope === "archive" ? (true as const) : undefined;
};

/** Trash reads deleted cards; every other scope, cards never deleted. */
export const scopeDeleted = (scope: CardListScope = "library") =>
  scope === "trash" ? (true as const) : undefined;

/** A flag column that equals `value`, or is missing for `undefined`. */
const flagIs = (
  column: typeof cards.isDeleted | typeof folderCards.isArchived,
  value: true | undefined
) => (value === undefined ? isNull(column) : eq(column, true));

const savedAtBounds = (
  column: typeof cards.savedAt | typeof folderCards.cardSavedAt,
  bounds?: SavedAtBounds
): Fragment[] => [
  ...(bounds?.gte === undefined ? [] : [gte(column, bounds.gte)]),
  ...(bounds?.lte === undefined ? [] : [lte(column, bounds.lte)]),
  ...(bounds?.lte === undefined && bounds?.lt !== undefined
    ? [lt(column, bounds.lt)]
    : []),
];

/** The WHERE clause of a card list (`buildCardListQuery`). */
export const cardListWhere = (
  options: CardListOptions
): Fragment | undefined => {
  const archived = scopeArchived(options.scope);
  const types = options.types?.length ? [...new Set(options.types)] : undefined;
  return and(
    flagIs(cards.isDeleted, scopeDeleted(options.scope)),
    ...(archived === "any" ? [] : [flagIs(cards.isArchived, archived)]),
    ...(options.favoritesOnly ? [eq(cards.isFavorited, true)] : []),
    ...(types ? [inArray(cards.type, types)] : []),
    ...savedAtBounds(cards.savedAt, options.savedAt),
    ...(options.includeHidden
      ? []
      : [or(isNull(cards.isHidden), eq(cards.isHidden, false))])
  );
};

/** Card-list order: by saved date, then creation time and ID. */
export const cardListOrder = (order: "asc" | "desc") => {
  const by = order === "asc" ? asc : desc;
  return [by(cards.savedAt), by(cards.creationTime), by(cards.id)];
};

/** `takeCardList`: up to `limit` cards of a list, in order. */
export const takeCardList = (
  ctx: Pick<ReadContext, "vault">,
  options: CardListOptions,
  order: "asc" | "desc",
  limit: number
): CardDoc[] =>
  vaultDocuments<CardDoc>(
    ctx.vault,
    cards,
    sql`${whereClause(cardListWhere(options))} ${orderBy(...cardListOrder(order))} LIMIT ${limit}`
  );

/** `keepVisible`: cards without the hidden ones, flagged or tagged. */
export const keepVisible = <T extends Pick<CardDoc, "isHidden" | "tags">>(
  list: T[],
  includeHidden?: boolean
): T[] => (includeHidden ? list : list.filter((card) => !isCardHidden(card)));

/** A folder's card rows (`buildFolderCardListQuery`), in saved-date order. */
export const folderCardRowsWhere = (
  folderId: string,
  options: Pick<CardListOptions, "savedAt" | "scope" | "types">
) => {
  const archived = scopeArchived(options.scope);
  const types = options.types?.length ? [...options.types] : undefined;
  return and(
    eq(folderCards.folderId, folderId),
    flagIs(folderCards.isDeleted, scopeDeleted(options.scope)),
    ...(archived === "any" ? [] : [flagIs(folderCards.isArchived, archived)]),
    ...(types ? [inArray(folderCards.type, types)] : []),
    ...savedAtBounds(folderCards.cardSavedAt, options.savedAt)
  );
};

export const folderCardRowsOrder = (order: "asc" | "desc") => {
  const by = order === "asc" ? asc : desc;
  return [
    by(folderCards.cardSavedAt),
    by(folderCards.creationTime),
    by(folderCards.id),
  ];
};
