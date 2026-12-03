import type { CardType } from "@teak/convex/shared/constants";
import { savedAtOf } from "@teak/convex/shared/search/sort";
import { and, eq, inArray, isNull, or, type SQL, sql } from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";
import { cards } from "../../vault/schema";
import type { CardDoc } from "../cards/finish";
import type { CardListScope } from "../cards/list";
import type { ReadContext } from "../context";
import { documentsFrom } from "../documents";

// What the search reads share: the archive filters Convex's search takes,
// loading cards by ID, date ranges, and the null-aware ordering a keyset
// cursor resumes from (`card/listQuery.ts`, `card/queryUtils.ts`).

export type ArchivedFilter = "exclude" | "only" | "include";

/** A date word's range, named `createdAtRange` for clients. */
export interface CreatedAtRange {
  end: number;
  start: number;
}

/** `cardListScope`: the list an archive filter and Trash read. */
export const cardListScope = (
  archived: ArchivedFilter | undefined,
  trash?: boolean
): CardListScope => {
  if (trash) {
    return "trash";
  }
  if (archived === "only") {
    return "archive";
  }
  return archived === "include" ? "libraryAndArchive" : "library";
};

/** `isSavedAtInRange`. */
export const isSavedAtInRange = (
  savedAt: number,
  range?: CreatedAtRange
): boolean => !range || (savedAt >= range.start && savedAt < range.end);

/** `ensureValidRange`: Convex throws a plain error, answered as a 500. */
export const ensureValidRange = (range?: CreatedAtRange) => {
  if (range && range.start >= range.end) {
    throw new Error("Invalid createdAtRange");
  }
};

/** A flag column that is `true`, or missing for `undefined` (Convex `eq`). */
export const flagEquals = (column: SQLiteColumn, value: true | undefined) =>
  value === undefined ? isNull(column) : eq(column, true);

/** A flag column that isn't `true` (Convex `neq(field, true)`). */
export const flagNotTrue = (column: SQLiteColumn) =>
  or(isNull(column), eq(column, false)) as SQL;

/** A card's saved date: `savedAt`, or `createdAt` on an older row. */
export const cardSavedAt = (card: CardDoc) => savedAtOf(card);

// Durable Object SQLite and D1 bind at most 100 parameters per statement.
const ID_BATCH = 90;

/** Cards by ID, in the order asked, without the ones that don't exist. */
export const loadCards = (
  ctx: Pick<ReadContext, "vault">,
  cardIds: readonly string[]
): CardDoc[] => {
  const byId = loadCardMap(ctx, cardIds);
  return cardIds.flatMap((id) => {
    const card = byId.get(id);
    return card ? [card] : [];
  });
};

/** Cards by ID, as a map. */
export const loadCardMap = (
  ctx: Pick<ReadContext, "vault">,
  cardIds: readonly string[]
): Map<string, CardDoc> => {
  const unique = [...new Set(cardIds)];
  const byId = new Map<string, CardDoc>();
  for (let start = 0; start < unique.length; start += ID_BATCH) {
    const batch = unique.slice(start, start + ID_BATCH);
    for (const card of documentsFrom<CardDoc>(
      cards,
      ctx.vault.select().from(cards).where(inArray(cards.id, batch)).values()
    )) {
      byId.set(card._id, card);
    }
  }
  return byId;
};

/** One card by ID, whoever owns it (Convex `db.get`), or null. */
export const loadCard = (
  ctx: Pick<ReadContext, "vault">,
  cardId: string
): CardDoc | null => loadCardMap(ctx, [cardId]).get(cardId) ?? null;

export type KeyValue = number | string | null;

/**
 * Rows ordered after `values` on `columns`, in `order`. A missing value
 * (SQL NULL) sorts first, as Convex sorts `undefined` before any number.
 */
export const keyedAfter = (
  columns: readonly SQLiteColumn[],
  values: readonly KeyValue[],
  order: "asc" | "desc"
): SQL => {
  const equal = (column: SQLiteColumn, value: KeyValue) =>
    value === null ? isNull(column) : eq(column, value);
  const beyond = (column: SQLiteColumn, value: KeyValue): SQL => {
    if (order === "asc") {
      return value === null
        ? sql`${column} IS NOT NULL`
        : sql`${column} > ${value}`;
    }
    return value === null
      ? sql`0`
      : (or(isNull(column), sql`${column} < ${value}`) as SQL);
  };
  return or(
    ...columns.map((column, index) =>
      and(
        ...columns
          .slice(0, index)
          .map((before, at) => equal(before, values[at] ?? null)),
        beyond(column, values[index] ?? null)
      )
    )
  ) as SQL;
};

/** Types a list keeps: none means every type. */
export const typeList = (
  types: readonly CardType[] | undefined
): CardType[] | undefined => (types?.length ? [...new Set(types)] : undefined);
