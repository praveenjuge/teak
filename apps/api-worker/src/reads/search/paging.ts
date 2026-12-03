import { and, asc, desc, not, type SQL } from "drizzle-orm";
import type { SQLiteColumn, SQLiteTable } from "drizzle-orm/sqlite-core";
import { InvalidCursorError } from "../appApi";
import type { ReadContext } from "../context";
import { documentsFrom } from "../documents";
import { decodePageCursor, END_CURSOR, encodePageCursor } from "../pagination";
import { type KeyValue, keyedAfter } from "./common";

// Convex's `.paginate()` over one index range, with teak-api's cursors: a
// page holds the next `numItems` rows the range orders by its fields, then
// `_creationTime` and `_id`. As on Convex, a page that comes back full says
// there may be more (`isDone: false`) without looking for it, and a cursor
// at the end reads an empty, done page.

export interface PaginationArgs {
  cursor: string | null;
  endCursor?: string | null;
  numItems: number;
}

export interface KeyedRange<T> {
  /** The range's sort fields, then `creation_time` and `id`. */
  columns: readonly SQLiteColumn[];
  keyOf: (row: T) => KeyValue[];
  order: "asc" | "desc";
  table: SQLiteTable;
  where: SQL | undefined;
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

/** A cursor's sort key, `"end"`, or null for the start of the range. */
export const decodeKey = (
  cursor: string | null | undefined,
  length: number
): KeyValue[] | "end" | null => {
  const position = decodePageCursor<unknown>(cursor);
  if (position === null || position === "end") {
    return position;
  }
  if (!isKey(position, length)) {
    throw new InvalidCursorError();
  }
  return position;
};

/** The next page of a keyed range, as `.paginate()` reads it. */
export const pageKeyed = <T>(
  ctx: Pick<ReadContext, "vault">,
  range: KeyedRange<T>,
  args: PaginationArgs
): RowPage<T> => {
  const start = decodeKey(args.cursor, range.columns.length);
  const end = args.endCursor
    ? decodeKey(args.endCursor, range.columns.length)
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
  const base = ctx.vault
    .select()
    .from(range.table)
    .where(where)
    .orderBy(...range.columns.map((column) => by(column)));
  // A page with an end holds every row up to it, as Convex's `endCursor`.
  if (end && args.endCursor) {
    return {
      rows: documentsFrom<T>(range.table, base.values()),
      isDone: end === "end",
      continueCursor: args.endCursor,
    };
  }
  const limit = Math.max(1, Math.floor(args.numItems));
  const rows = documentsFrom<T>(range.table, base.limit(limit).values());
  const last = rows.at(-1);
  if (rows.length < limit || !last) {
    return { rows, isDone: true, continueCursor: END_CURSOR };
  }
  return {
    rows,
    isDone: false,
    continueCursor: encodePageCursor(range.keyOf(last)),
  };
};
