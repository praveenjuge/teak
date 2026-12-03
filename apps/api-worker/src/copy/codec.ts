import { createHash } from "node:crypto";
import { getTableColumns } from "drizzle-orm";
import { getTableConfig, type SQLiteTable } from "drizzle-orm/sqlite-core";

// A Convex document and the row that stores it, both ways, read from the
// Drizzle schema alone (src/schema/columns.ts has the conventions).
//
// Documents are in Convex's JSON form (`convexToJson`), as the workflow RPC
// gateway sends them, so a float Convex can't write as a JSON number (NaN,
// ±Infinity, -0) arrives as `{ "$float": ... }`: inside a JSON column it is
// kept as it came, and in a number column it can't be stored, so the copy
// reports it.

/** A document in Convex's JSON form. */
export type ConvexDocument = Record<string, unknown>;

/** A value SQLite stores for one column. */
export type SqlValue = number | string | null;

/** A row, keyed by SQL column name. */
export type Row = Record<string, SqlValue>;

type Kind = "boolean" | "json" | "number" | "string";

interface Column {
  column: string;
  field: string;
  kind: Kind;
  notNull: boolean;
  /** SQL NULL is a stored `null`, not a missing field (Polar's nullables). */
  nullIsValue: boolean;
}

export interface TableCodec {
  columns: Column[];
  /** The SQL column that holds the document's ID: the upsert's key. */
  key: string;
  name: string;
}

// Columns that are the table's own, not part of the document: the FTS5 row
// ID (`seq`).
const LOCAL_COLUMNS = new Set(["seq"]);

const KINDS: Record<string, Kind> = {
  boolean: "boolean",
  json: "json",
  number: "number",
  string: "string",
};

/**
 * How to turn documents into rows of `table`. A table with `creationTime`
 * holds Convex documents (`id` is `_id`); one without holds a component's
 * rows, which come without system fields, so `id` is their own `id`.
 */
export const tableCodec = (
  table: SQLiteTable,
  { nullable = [] }: { nullable?: readonly string[] } = {}
): TableCodec => {
  const columns = getTableColumns(table);
  const system = "creationTime" in columns;
  const fieldFor = (key: string) => {
    if (system && key === "id") {
      return "_id";
    }
    if (system && key === "creationTime") {
      return "_creationTime";
    }
    return key;
  };
  const codec: Column[] = [];
  for (const [key, column] of Object.entries(columns)) {
    if (LOCAL_COLUMNS.has(key)) {
      continue;
    }
    const kind = KINDS[column.dataType];
    if (!kind) {
      throw new Error(`${column.name}: no codec for ${column.dataType}`);
    }
    codec.push({
      column: column.name,
      field: fieldFor(key),
      kind,
      notNull: column.notNull,
      nullIsValue: nullable.includes(key),
    });
  }
  for (const field of nullable) {
    if (!(field in columns) || columns[field]?.notNull) {
      throw new Error(`${field}: not a nullable column`);
    }
  }
  return { columns: codec, key: "id", name: getTableConfig(table).name };
};

/** JSON with every object's keys sorted, so equal values read the same. */
export const canonicalJson = (value: unknown): string =>
  JSON.stringify(value, (_key, inner: unknown) =>
    inner && typeof inner === "object" && !Array.isArray(inner)
      ? Object.fromEntries(
          Object.entries(inner as Record<string, unknown>).sort(([a], [b]) =>
            a < b ? -1 : Number(a > b)
          )
        )
      : inner
  );

const sha256 = (text: string) =>
  createHash("sha256").update(text, "utf8").digest("hex");

/** One document's hash: SHA-256 of its canonical JSON. */
export const documentHash = (document: ConvexDocument) =>
  sha256(canonicalJson(document));

export interface Digest {
  count: number;
  /** SHA-256 over each document's ID and hash, in ID order. */
  hash: string;
}

/** A table's digest from its documents' IDs and hashes, in any order. */
export const tableDigest = (entries: [id: string, hash: string][]): Digest => {
  const sorted = [...entries].sort(([a], [b]) => (a < b ? -1 : Number(a > b)));
  const hasher = createHash("sha256");
  for (const [id, hash] of sorted) {
    hasher.update(`${id} ${hash}\n`, "utf8");
  }
  return { count: sorted.length, hash: hasher.digest("hex") };
};

const encodeValue = (column: Column, value: unknown): SqlValue => {
  if (value === null && column.nullIsValue) {
    return null;
  }
  switch (column.kind) {
    case "string":
      if (typeof value === "string") {
        return value;
      }
      break;
    case "number":
      if (typeof value === "number" && Number.isFinite(value)) {
        return value;
      }
      break;
    case "boolean":
      if (typeof value === "boolean") {
        return value ? 1 : 0;
      }
      break;
    default:
      return canonicalJson(value);
  }
  throw new Error(`${column.field}: can't store ${canonicalJson(value)}`);
};

export type Encoded = { row: Row } | { error: string };

/**
 * The row that stores `document`, or why it can't be stored as it is: a
 * field the table has no column for, a missing required field, or a value
 * of the wrong type.
 */
export const encodeDocument = (
  codec: TableCodec,
  document: ConvexDocument
): Encoded => {
  const known = new Set(codec.columns.map((column) => column.field));
  const unknown = Object.keys(document).filter((field) => !known.has(field));
  if (unknown.length) {
    return { error: `no column for ${unknown.sort().join(", ")}` };
  }
  const row: Row = {};
  try {
    for (const column of codec.columns) {
      const value = document[column.field];
      if (value === undefined) {
        if (column.notNull || column.nullIsValue) {
          return { error: `${column.field}: missing` };
        }
        row[column.column] = null;
      } else {
        row[column.column] = encodeValue(column, value);
      }
    }
  } catch (error) {
    return { error: (error as Error).message };
  }
  return { row };
};

const decodeValue = (column: Column, value: SqlValue): unknown => {
  switch (column.kind) {
    case "string":
      return String(value);
    case "number":
      return Number(value);
    case "boolean":
      return value === 1;
    default:
      return JSON.parse(String(value));
  }
};

/** The document a stored row holds: `encodeDocument` undone. */
export const decodeRow = (codec: TableCodec, row: Row): ConvexDocument => {
  const document: ConvexDocument = {};
  for (const column of codec.columns) {
    const value = row[column.column];
    if (value === null || value === undefined) {
      if (column.nullIsValue) {
        document[column.field] = null;
      }
      continue;
    }
    document[column.field] = decodeValue(column, value);
  }
  return document;
};

/** A document's ID, which every copied table's rows have. */
export const documentId = (codec: TableCodec, document: ConvexDocument) => {
  const field = codec.columns.find((column) => column.column === codec.key);
  const id = field ? document[field.field] : undefined;
  return typeof id === "string" ? id : null;
};
