import { getTableColumns } from "drizzle-orm";
import type { SQLiteTable } from "drizzle-orm/sqlite-core";
import {
  decodeRow,
  type Row,
  type SqlValue,
  type StoredDocument,
  type TableCodec,
} from "../documents/codec";
import { codecFor, DOCUMENT_TABLES } from "../documents/tables";

// Rows as the documents they hold. Reads select whole rows with Drizzle and
// decode them with the table codec (src/backend/documents/codec.ts): `id` and
// `creation_time` as `_id` and `_creationTime`, a missing optional field
// left out, JSON columns parsed. Writes encode with the same codec, so a
// written document reads back unchanged.

const CODECS = new Map<SQLiteTable, TableCodec>(
  DOCUMENT_TABLES.map((spec) => [spec.table, codecFor(spec)])
);

const codecOf = (table: SQLiteTable): TableCodec => {
  const codec = CODECS.get(table);
  if (!codec) {
    throw new Error("not a table that holds documents");
  }
  return codec;
};

/** The SQL name of a table that holds documents. */
export const tableNameOf = (table: SQLiteTable): string => codecOf(table).name;

/** Every column of `table`, in the order `db.select(columnsOf(table))` returns them. */
export const columnsOf = <T extends SQLiteTable>(table: T) =>
  getTableColumns(table);

const columnNames = (table: SQLiteTable) =>
  Object.values(getTableColumns(table)).map((column) => column.name);

/**
 * Decodes the raw values of whole rows of `table`, as `.values()` gives them
 * for `db.select().from(table)`, into documents.
 */
export const documentsFrom = <D = StoredDocument>(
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

/**
 * Decodes whole rows of `table`, keyed by SQL column name as Effect SQL
 * returns them, into documents.
 */
export const documentsOfRows = <D = StoredDocument>(
  table: SQLiteTable,
  rows: readonly object[]
): D[] => {
  const codec = codecOf(table);
  return rows.map((row) => decodeRow(codec, row as Row) as D);
};

/** One document, or null. */
export const documentFrom = <D = StoredDocument>(
  table: SQLiteTable,
  rows: unknown[][]
): D | null => documentsFrom<D>(table, rows)[0] ?? null;
