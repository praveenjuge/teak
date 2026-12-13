import {
  decodeRow,
  type Row,
  type StoredDocument,
  type TableCodec,
} from "../documents/codec";
import { codecFor, DOCUMENT_TABLES } from "../documents/tables";
import type { AnyTable } from "../schema/table";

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

export const tableNameOf = (table: AnyTable): string => codecOf(table).name;

export const documentsOfRows = <D = StoredDocument>(
  table: AnyTable,
  rows: readonly object[]
): D[] => {
  const codec = codecOf(table);
  return rows.map((row) => decodeRow(codec, row as Row) as D);
};
