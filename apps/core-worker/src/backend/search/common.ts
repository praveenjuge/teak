import type { CardType } from "@teak/shared/constants";
import { savedAtOf } from "@teak/shared/search/sort";
import { Effect } from "effect";
import type { CardDoc } from "../cards/finish";
import type { CardListScope } from "../cards/list";
import { ReadError } from "../reads/appApi";
import type { ReadContext } from "../reads/context";
import type { Column } from "../schema/table";
import { cards } from "../vault/schema";
import { and, eq, type Fragment, isNull, or, sql } from "../vault/sqlExpr";
import { vaultDocuments } from "../vault/vaultSql";

export type ArchivedFilter = "exclude" | "only" | "include";

export interface CreatedAtRange {
  end: number;
  start: number;
}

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

export const isSavedAtInRange = (
  savedAt: number,
  range?: CreatedAtRange
): boolean => !range || (savedAt >= range.start && savedAt < range.end);

export const ensureValidRange = Effect.fnUntraced(function* (
  range?: CreatedAtRange
) {
  if (range && range.start >= range.end) {
    return yield* Effect.fail(
      new ReadError({
        code: "INVALID_INPUT",
        message: "The saved dates must start before they end",
      })
    );
  }
});

export const flagEquals = (column: Column, value: true | undefined) =>
  value === undefined ? isNull(column) : eq(column, true);

export const flagNotTrue = (column: Column) =>
  or(isNull(column), eq(column, false)) as Fragment;

export const cardSavedAt = (card: CardDoc) => savedAtOf(card);

// Durable Object SQLite and D1 bind at most 100 parameters per statement.
const ID_BATCH = 90;

export const loadCards = Effect.fnUntraced(function* (
  ctx: Pick<ReadContext, "vault">,
  cardIds: readonly string[]
): Effect.fn.Return<CardDoc[]> {
  const byId = yield* loadCardMap(ctx, cardIds);
  return cardIds.flatMap((id) => {
    const card = byId.get(id);
    return card ? [card] : [];
  });
});

export const loadCardMap = Effect.fnUntraced(function* (
  ctx: Pick<ReadContext, "vault">,
  cardIds: readonly string[]
): Effect.fn.Return<Map<string, CardDoc>> {
  const unique = [...new Set(cardIds)];
  const byId = new Map<string, CardDoc>();
  for (let start = 0; start < unique.length; start += ID_BATCH) {
    const batch = unique.slice(start, start + ID_BATCH);
    for (const card of yield* vaultDocuments<CardDoc>(
      ctx.vault,
      cards,
      ctx.vault.sql`WHERE id IN ${ctx.vault.sql.in(batch)}`
    )) {
      byId.set(card._id, card);
    }
  }
  return byId;
});

export const loadCard = Effect.fnUntraced(function* (
  ctx: Pick<ReadContext, "vault">,
  cardId: string
): Effect.fn.Return<CardDoc | null> {
  return (yield* loadCardMap(ctx, [cardId])).get(cardId) ?? null;
});

export type KeyValue = number | string | null;

export const keyedAfter = (
  columns: readonly Column[],
  values: readonly KeyValue[],
  order: "asc" | "desc"
): Fragment => {
  const equal = (column: Column, value: KeyValue) =>
    value === null ? isNull(column) : eq(column, value);
  const beyond = (column: Column, value: KeyValue): Fragment => {
    if (order === "asc") {
      return value === null
        ? sql`${column} IS NOT NULL`
        : sql`${column} > ${value}`;
    }
    return value === null
      ? sql`0`
      : (or(isNull(column), sql`${column} < ${value}`) as Fragment);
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
  ) as Fragment;
};

export const typeList = (
  types: readonly CardType[] | undefined
): CardType[] | undefined => (types?.length ? [...new Set(types)] : undefined);
