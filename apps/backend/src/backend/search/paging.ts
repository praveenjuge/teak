import { Effect } from "effect";
import { InvalidCursorError } from "../reads/appApi";
import type { ReadContext } from "../reads/context";
import {
  decodePageCursor,
  END_CURSOR,
  encodePageCursor,
} from "../reads/pagination";
import type { AnyTable, Column } from "../schema/table";
import {
  and,
  asc,
  desc,
  type Fragment,
  not,
  orderBy,
  sql,
  whereClause,
} from "../vault/sqlExpr";
import { vaultDocuments } from "../vault/vaultSql";
import { type KeyValue, keyedAfter } from "./common";
import type { VaultDoc } from "../writes/store";

export interface PaginationArgs {
  cursor: string | null;
  endCursor?: string | null;
  numItems: number;
}

export interface KeyedRange<T> {
  columns: readonly Column[];
  keyOf: (row: T) => KeyValue[];
  order: "asc" | "desc";
  table: AnyTable;
  where: Fragment | undefined;
}

export interface RowPage<T> {
  continueCursor: string;
  isDone: boolean;
  rows: T[];
}

const isKey = (value: unknown, length: number): value is KeyValue[] =>
  Array.isArray(value) &&
  value.length === length &&
  value.every(
    (part) =>
      part === null || typeof part === "number" || typeof part === "string"
  );

export const decodeKey = Effect.fnUntraced(function* (
  cursor: string | null | undefined,
  length: number
): Effect.fn.Return<KeyValue[] | "end" | null, InvalidCursorError> {
  const position = yield* decodePageCursor<unknown>(cursor);
  if (position === null || position === "end") {
    return position;
  }
  if (!isKey(position, length)) {
    return yield* Effect.fail(new InvalidCursorError());
  }
  return position;
});

export const pageKeyed = Effect.fnUntraced(function* <T extends VaultDoc>(
  ctx: Pick<ReadContext, "vault">,
  range: KeyedRange<T>,
  args: PaginationArgs
): Effect.fn.Return<RowPage<T>, InvalidCursorError> {
  const start = yield* decodeKey(args.cursor, range.columns.length);
  const end = args.endCursor
    ? yield* decodeKey(args.endCursor, range.columns.length)
    : null;
  if (start === "end") {
    return { rows: [], isDone: true, continueCursor: END_CURSOR };
  }
  const by = range.order === "asc" ? asc : desc;
  const where = and(
    range.where,
    start ? keyedAfter(range.columns, start, range.order) : undefined,
    end && end !== "end"
      ? not(keyedAfter(range.columns, end, range.order))
      : undefined
  );
  const base = sql`${whereClause(where)} ${orderBy(
    ...range.columns.map((column) => by(column))
  )}`;
  if (end && args.endCursor) {
    return {
      rows: yield* vaultDocuments<T>(ctx.vault, range.table, base),
      isDone: end === "end",
      continueCursor: args.endCursor,
    };
  }
  const limit = Math.max(1, Math.floor(args.numItems));
  const rows = yield* vaultDocuments<T>(
    ctx.vault,
    range.table,
    sql`${base} LIMIT ${limit}`
  );
  const last = rows.at(-1);
  if (rows.length < limit || !last) {
    return { rows, isDone: true, continueCursor: END_CURSOR };
  }
  return {
    rows,
    isDone: false,
    continueCursor: encodePageCursor(range.keyOf(last)),
  };
});
