import schema from "@teak/convex/schema";
import type { TableCodec } from "../copy/codec";
import { COPY_SPECS, codecFor } from "../copy/tables";

// What the Convex runtime (src/convex) knows about each table it reads: its
// home (the vault or D1), its SQL table and columns (the account copy's
// codec), and the indexes and search indexes Convex's schema declares, which
// queries name. The vault's SQL indexes are Convex's without their leading
// `userId`, so a range on `userId` and then the rest still reads an index.

export type Column = TableCodec["columns"][number];

export interface IndexDef {
  /** Fields in index order, then Convex's own `_creationTime` and `_id`. */
  fields: string[];
}

export interface SearchIndexDef {
  filterFields: string[];
  /** The FTS5 table and the column that holds `searchField`. */
  fts: { column: string; table: string };
  searchField: string;
}

export interface TableDef {
  codec: TableCodec;
  columns: Map<string, Column>;
  home: "global" | "vault";
  indexes: Map<string, IndexDef>;
  name: string;
  searchIndexes: Map<string, SearchIndexDef>;
}

interface ExportedTable {
  indexes: { fields: string[]; indexDescriptor: string }[];
  searchIndexes: {
    filterFields: string[];
    indexDescriptor: string;
    searchField: string;
  }[];
}

const SYSTEM_INDEX_FIELDS = ["_creationTime", "_id"];

/** The FTS5 index (migrations/vault/0002_card_search_fts.sql) over each searched field. */
const FTS: Record<string, { column: string; table: string }> = {
  "cardSearchDocuments.searchableText": {
    table: "card_search_fts",
    column: "searchable_text",
  },
  "cardSearchDocuments.ocrText": {
    table: "card_search_fts",
    column: "ocr_text",
  },
  "cardTextContents.text": { table: "card_text_fts", column: "text" },
};

const exportedTables = (
  schema as unknown as {
    tables: Record<string, { export: () => ExportedTable }>;
  }
).tables;

const buildTable = (spec: (typeof COPY_SPECS)[number]): TableDef => {
  const codec = codecFor(spec);
  const exported = exportedTables[spec.convex]?.export();
  const indexes = new Map<string, IndexDef>([
    ["by_creation_time", { fields: [...SYSTEM_INDEX_FIELDS] }],
    ["by_id", { fields: ["_id"] }],
  ]);
  for (const index of exported?.indexes ?? []) {
    indexes.set(index.indexDescriptor, {
      fields: [...index.fields, ...SYSTEM_INDEX_FIELDS],
    });
  }
  const searchIndexes = new Map<string, SearchIndexDef>();
  for (const index of exported?.searchIndexes ?? []) {
    const fts = FTS[`${spec.convex}.${index.searchField}`];
    if (fts) {
      searchIndexes.set(index.indexDescriptor, {
        filterFields: index.filterFields,
        searchField: index.searchField,
        fts,
      });
    }
  }
  return {
    codec,
    columns: new Map(codec.columns.map((column) => [column.field, column])),
    home: spec.home,
    indexes,
    name: spec.convex,
    searchIndexes,
  };
};

const TABLES = new Map<string, TableDef>(
  COPY_SPECS.map((spec) => [spec.convex, buildTable(spec)])
);

/** Thrown for a table teak-api doesn't hold: Convex keeps it (NOT_COPIED). */
export class UnservedTableError extends Error {
  constructor(table: string) {
    super(`teak-api doesn't hold the Convex table "${table}"`);
    this.name = "UnservedTableError";
  }
}

export const tableDef = (name: string): TableDef => {
  const table = TABLES.get(name);
  if (!table) {
    throw new UnservedTableError(name);
  }
  return table;
};

export const allTables = (): TableDef[] => [...TABLES.values()];
