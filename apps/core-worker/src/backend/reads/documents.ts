import {
  decodeRow,
  type Row,
  type StoredDocument,
  type TableCodec,
} from "../documents/codec";
import { codecFor, DOCUMENT_TABLES } from "../documents/tables";
import type { AnyTable } from "../schema/table";

// Rows as the documents they hold. Reads select whole rows with Effect SQL and
// decode them with the table codec (src/backend/documents/codec.ts): `id` and
// `creation_time` as `_id` and `_creationTime`, a missing optional field
// left out, JSON columns parsed. Writes encode with the same codec, so a
// written document reads back unchanged.

const CODECS = new Map<AnyTable, TableCodec>(
  DOCUMENT_TABLES.map((spec) => [spec.table, codecFor(spec)])
);

const codecOf = (table: AnyTable): TableCodec => {
  const codec = CODECS.get(table);
  if (!codec) {
    throw new Error("not a table that holds documents");
  }
  return codec;
};

/** The SQL name of a table that holds documents. */
export const tableNameOf = (table: AnyTable): string => codecOf(table).name;

/**
 * Decodes whole rows of `table`, keyed by SQL column name as Effect SQL
 * returns them, into documents.
 */
export const documentsOfRows = <D = StoredDocument>(
  table: AnyTable,
  rows: readonly object[]
): D[] => {
  const codec = codecOf(table);
  return rows.map((row) => decodeRow(codec, row as Row) as D);
};
