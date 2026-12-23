import { Result } from "effect";
import { type AnyTable, tableConfig } from "../schema/table";

// A document and the row that stores it, both ways, read from the table
// definitions alone (src/schema/columns.ts has the conventions).
//
// Documents are in the app's wire format (`toWireJson`), as the workflow RPC
// gateway sends them, so a float JSON has no number for (NaN, ±Infinity, -0)
// arrives as `{ "$float": ... }`: inside a JSON column it is kept as it came,
// and a number column can't store it, so encoding reports it.

/** A document in the app's wire format. */
export type StoredDocument = Record<string, unknown>;

export type SqlValue = number | string | null;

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
  key: string;
  name: string;
}

const LOCAL_COLUMNS = new Set(["seq"]);

export const tableCodec = (
  table: AnyTable,
  { nullable = [] }: { nullable?: readonly string[] } = {}
): TableCodec => {
  const { columns, name } = tableConfig(table);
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
    codec.push({
      column: column.name,
      field: fieldFor(key),
      kind: column.kind,
      notNull: column.notNull,
      nullIsValue: nullable.includes(key),
    });
  }
  for (const field of nullable) {
    if (!(field in columns) || columns[field]?.notNull) {
      throw new Error(`${field}: not a nullable column`);
    }
  }
  return { columns: codec, key: "id", name };
};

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

const encodeValue = (
  column: Column,
  value: unknown
): Result.Result<SqlValue, string> => {
  if (value === null && column.nullIsValue) {
    return Result.succeed(null);
  }
  switch (column.kind) {
    case "string":
      if (typeof value === "string") {
        return Result.succeed(value);
      }
      break;
    case "number":
      if (typeof value === "number" && Number.isFinite(value)) {
        return Result.succeed(value);
      }
      break;
    case "boolean":
      if (typeof value === "boolean") {
        return Result.succeed(value ? 1 : 0);
      }
      break;
    default:
      return Result.succeed(canonicalJson(value));
  }
  return Result.fail(`${column.field}: can't store ${canonicalJson(value)}`);
};

export type Encoded = { row: Row } | { error: string };

/**
 * The row that stores `document`, or why it can't be stored as it is: a
 * field the table has no column for, a missing required field, or a value
 * of the wrong type.
 */
export const encodeDocument = (
  codec: TableCodec,
  document: StoredDocument
): Encoded => {
  const known = new Set(codec.columns.map((column) => column.field));
  const unknown = Object.keys(document).filter((field) => !known.has(field));
  if (unknown.length) {
    return { error: `no column for ${unknown.sort().join(", ")}` };
  }
  const row: Row = {};
  for (const column of codec.columns) {
    const value = document[column.field];
    if (value === undefined) {
      if (column.notNull || column.nullIsValue) {
        return { error: `${column.field}: missing` };
      }
      row[column.column] = null;
      continue;
    }
    const stored = encodeValue(column, value);
    if (Result.isFailure(stored)) {
      return { error: stored.failure };
    }
    row[column.column] = stored.success;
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

export const decodeRow = (codec: TableCodec, row: Row): StoredDocument => {
  const document: StoredDocument = {};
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

export const documentId = (codec: TableCodec, document: StoredDocument) => {
  const field = codec.columns.find((column) => column.column === codec.key);
  const id = field ? document[field.field] : undefined;
  return typeof id === "string" ? id : null;
};
