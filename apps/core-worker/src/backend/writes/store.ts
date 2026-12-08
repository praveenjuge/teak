import { type SQL, sql } from "drizzle-orm";
import type { SQLiteTable } from "drizzle-orm/sqlite-core";
import {
  decodeRow,
  encodeDocument,
  type Row,
  type SqlValue,
  type StoredDocument,
  type TableCodec,
  tableCodec,
} from "../documents/codec";
import type { VaultDb } from "../reads/context";

// Document writes on a vault's SQLite: insert, patch, replace and delete whole
// documents. Rows are encoded with the table codec (src/backend/documents/codec.ts), so a
// written row reads back as the document it was, and a patch writes only the
// columns it changes (the FTS5 triggers re-index a search row only when its
// text changes). Every call is synchronous: writes run inside the vault's
// transaction.

const CODECS = new Map<SQLiteTable, TableCodec>();

const codecOf = (table: SQLiteTable): TableCodec => {
  let codec = CODECS.get(table);
  if (!codec) {
    codec = tableCodec(table);
    CODECS.set(table, codec);
  }
  return codec;
};

// The ID alphabet: lowercase base32 without i, l, o and u.
const ID_ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";
const ID_LENGTH = 32;

/**
 * A new document ID, shaped as stored IDs are (32 characters of base32), so
 * every client and stored reference keeps treating IDs as opaque text.
 */
export const newDocumentId = (): string => {
  const bytes = new Uint8Array(ID_LENGTH);
  crypto.getRandomValues(bytes);
  let id = "";
  for (const byte of bytes) {
    id += ID_ALPHABET[byte % ID_ALPHABET.length];
  }
  return id;
};

// The clock stands still while a Worker computes, so every insert of one
// write sees the same `Date.now()`. Creation times still have to order
// inserts: each one is a little past the last.
const CREATION_STEP = 1 / 1024;
let lastCreationTime = 0;

const nextCreationTime = (now: number) => {
  lastCreationTime = Math.max(now, lastCreationTime + CREATION_STEP);
  return lastCreationTime;
};

/** A document's fields, with `undefined` for a field the write removes. */
export type Fields = Record<string, unknown>;

/**
 * The fields a document of `T` may set: its columns' names, so a field the
 * table has no column for fails to compile.
 */
export type FieldsOf<T extends SQLiteTable> = {
  [K in Exclude<
    keyof T["$inferInsert"],
    "id" | "creationTime" | "seq"
  >]?: unknown;
};

const withoutUndefined = (document: Fields): StoredDocument =>
  Object.fromEntries(
    Object.entries(document).filter(([, value]) => value !== undefined)
  );

const encode = (codec: TableCodec, document: StoredDocument): Row => {
  const encoded = encodeDocument(codec, document);
  if ("error" in encoded) {
    throw new Error(`${codec.name}: ${encoded.error}`);
  }
  return encoded.row;
};

const columnList = (names: string[]) =>
  sql.join(
    names.map((name) => sql.identifier(name)),
    sql`, `
  );

const valueList = (values: SqlValue[]) =>
  sql.join(
    values.map((value) => sql`${value}`),
    sql`, `
  );

/** The documents in one vault, read and written whole. */
export class VaultDocs {
  readonly db: VaultDb;
  private readonly now: () => number;

  constructor(db: VaultDb, now: () => number = Date.now) {
    this.db = db;
    this.now = now;
  }

  /** Whole rows of `table`, as `.values()` gives them, as documents. */
  decode<D = StoredDocument>(table: SQLiteTable, rows: unknown[][]): D[] {
    const codec = codecOf(table);
    return rows.map((values) => {
      const row: Row = {};
      for (const [index, column] of codec.columns.entries()) {
        row[column.column] = (values[index] ?? null) as SqlValue;
      }
      return decodeRow(codec, row) as D;
    });
  }

  /**
   * Every document a query reads: `select` names the codec's columns in
   * order, so `decode` reads them back whatever local columns the table has.
   */
  select(table: SQLiteTable) {
    const codec = codecOf(table);
    return this.db
      .select(
        Object.fromEntries(
          codec.columns.map((column) => [
            column.column,
            sql`${sql.identifier(column.column)}`,
          ])
        ) as Record<string, SQL>
      )
      .from(table);
  }

  /** `ctx.db.get`: the document with this ID, or null. */
  get<D = StoredDocument>(table: SQLiteTable, id: string): D | null {
    const rows = this.select(table)
      .where(sql`${sql.identifier("id")} = ${id}`)
      .limit(1)
      .values();
    return this.decode<D>(table, rows)[0] ?? null;
  }

  /** `ctx.db.insert`: stores a new document and returns its ID. */
  insert<T extends SQLiteTable>(table: T, fields: FieldsOf<T>): string {
    const codec = codecOf(table);
    const id = newDocumentId();
    const row = encode(codec, {
      ...withoutUndefined(fields),
      _id: id,
      _creationTime: nextCreationTime(this.now()),
    });
    const names = Object.keys(row);
    this.db.run(
      sql`INSERT INTO ${sql.identifier(codec.name)} (${columnList(names)}) VALUES (${valueList(names.map((name) => row[name] ?? null))})`
    );
    return id;
  }

  /**
   * `ctx.db.patch`: merges `fields` into the document (`undefined` removes
   * a field) and writes the columns that changed. Throws for a missing
   * document.
   */
  patch<T extends SQLiteTable>(
    table: T,
    id: string,
    fields: FieldsOf<T>
  ): void {
    const current = this.get(table, id);
    if (!current) {
      throw new Error(`patch on missing document ${id}`);
    }
    this.write(table, id, current, { ...current, ...fields });
  }

  /** `ctx.db.replace`: the document becomes `value`, keeping its system fields. */
  replace<T extends SQLiteTable>(
    table: T,
    id: string,
    value: FieldsOf<T>
  ): void {
    const current = this.get(table, id);
    if (!current) {
      throw new Error(`replace on missing document ${id}`);
    }
    this.write(table, id, current, {
      ...value,
      _id: current._id,
      _creationTime: current._creationTime,
    });
  }

  /** `ctx.db.delete`. */
  delete(table: SQLiteTable, id: string): void {
    const codec = codecOf(table);
    this.db.run(
      sql`DELETE FROM ${sql.identifier(codec.name)} WHERE ${sql.identifier(codec.key)} = ${id}`
    );
  }

  private write(
    table: SQLiteTable,
    id: string,
    current: StoredDocument,
    next: Fields
  ): void {
    const codec = codecOf(table);
    const before = encode(codec, current);
    const after = encode(codec, withoutUndefined(next));
    const changed = Object.keys(after).filter(
      (name) => after[name] !== before[name]
    );
    if (changed.length === 0) {
      return;
    }
    this.db.run(
      sql`UPDATE ${sql.identifier(codec.name)} SET ${sql.join(
        changed.map(
          (name) => sql`${sql.identifier(name)} = ${after[name] ?? null}`
        ),
        sql`, `
      )} WHERE ${sql.identifier(codec.key)} = ${id}`
    );
  }
}
