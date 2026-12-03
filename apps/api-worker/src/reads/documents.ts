import { getTableColumns } from "drizzle-orm";
import type { SQLiteTable } from "drizzle-orm/sqlite-core";
import {
  type ConvexDocument,
  decodeRow,
  type Row,
  type SqlValue,
  type TableCodec,
} from "../copy/codec";
import { COPY_SPECS, codecFor } from "../copy/tables";

// Rows as the Convex documents they hold. Reads select whole rows with
// Drizzle and decode them with the account copy's codec (src/copy/codec.ts),
// the one that proved each copied document reads back unchanged: `id` and
// `creation_time` as `_id` and `_creationTime`, a missing optional field
// left out, JSON columns parsed. So a ported read starts from exactly the
// documents Convex's function started from.

const CODECS = new Map<SQLiteTable, TableCodec>(
  COPY_SPECS.map((spec) => [spec.table, codecFor(spec)])
);

const codecOf = (table: SQLiteTable): TableCodec => {
  const codec = CODECS.get(table);
  if (!codec) {
    throw new Error("not a table that holds Convex documents");
  }
  return codec;
};

/** Every column of `table`, in the order `db.select(columnsOf(table))` returns them. */
export const columnsOf = <T extends SQLiteTable>(table: T) =>
  getTableColumns(table);

const columnNames = (table: SQLiteTable) =>
  Object.values(getTableColumns(table)).map((column) => column.name);

/**
 * Decodes the raw values of whole rows of `table`, as `.values()` gives them
 * for `db.select().from(table)`, into Convex documents.
 */
export const documentsFrom = <D = ConvexDocument>(
  table: SQLiteTable,
  rows: unknown[][]
): D[] => {
  const codec = codecOf(table);
  const names = columnNames(table);
  return rows.map((values) => {
    const row: Row = {};
    for (const [index, name] of names.entries()) {
      row[name] = (values[index] ?? null) as SqlValue;
    }
    return decodeRow(codec, row) as D;
  });
};

/** One document, or null. */
export const documentFrom = <D = ConvexDocument>(
  table: SQLiteTable,
  rows: unknown[][]
): D | null => documentsFrom<D>(table, rows)[0] ?? null;
