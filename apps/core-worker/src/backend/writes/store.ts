import type { Fragment } from "effect/sql/Statement";
import { randomBytes, runCryptoSync } from "../../services/crypto";
import {
  decodeRow,
  encodeDocument,
  type Row,
  type StoredDocument,
  type TableCodec,
  tableCodec,
} from "../documents/codec";
import type { VaultDb } from "../reads/context";
import type { AnyTable, FieldOf } from "../schema/table";
import { vaultRows, vaultRun } from "../vault/vaultSql";

// Document writes on a vault's SQLite: insert, patch, replace and delete whole
// documents. Rows are encoded with the table codec (src/backend/documents/codec.ts), so a
// written row reads back as the document it was, and a patch writes only the
// columns it changes (the FTS5 triggers re-index a search row only when its
// text changes). Every call is synchronous: writes run inside the vault's
// transaction.

const CODECS = new Map<AnyTable, TableCodec>();

const codecOf = (table: AnyTable): TableCodec => {
  let codec = CODECS.get(table);
  if (!codec) {
    codec = tableCodec(table);
    CODECS.set(table, codec);
  }
  return codec;
};

const ID_ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";
const ID_LENGTH = 32;

export const newDocumentId = (): string => {
  const bytes = runCryptoSync(randomBytes(ID_LENGTH));
  let id = "";
  for (const byte of bytes) {
    id += ID_ALPHABET[byte % ID_ALPHABET.length];
  }
  return id;
};

const CREATION_STEP = 1 / 1024;
let lastCreationTime = 0;

const nextCreationTime = (now: number) => {
  lastCreationTime = Math.max(now, lastCreationTime + CREATION_STEP);
  return lastCreationTime;
};

export type Fields = Record<string, unknown>;

export type FieldsOf<T extends AnyTable> = {
  [K in Exclude<FieldOf<T>, "id" | "creationTime" | "seq">]?: unknown;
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

export class VaultDocs {
  readonly db: VaultDb;
  private readonly now: () => number;

  constructor(db: VaultDb, now: () => number = Date.now) {
    this.db = db;
    this.now = now;
  }

  get sql() {
    return this.db.sql;
  }

  all<D = StoredDocument>(table: AnyTable, rest?: Fragment): D[] {
    const { sql } = this.db;
    return vaultRows<Row>(
      sql<Row>`SELECT * FROM ${sql(codecOf(table).name)} ${rest ?? sql``}`
    ).map((row) => decodeRow(codecOf(table), row) as D);
  }

  first<D = StoredDocument>(table: AnyTable, rest?: Fragment): D | null {
    return this.all<D>(table, rest)[0] ?? null;
  }

  get<D = StoredDocument>(table: AnyTable, id: string): D | null {
    const { sql } = this.db;
    return this.first<D>(
      table,
      sql`WHERE ${sql(codecOf(table).key)} = ${id} LIMIT 1`
    );
  }

  insert<T extends AnyTable>(table: T, fields: FieldsOf<T>): string {
    const codec = codecOf(table);
    const id = newDocumentId();
    const row = encode(codec, {
      ...withoutUndefined(fields),
      _id: id,
      _creationTime: nextCreationTime(this.now()),
    });
    const { sql } = this.db;
    vaultRun(sql`INSERT INTO ${sql(codec.name)} ${sql.insert(row)}`);
    this.db.changed?.(codec.name, id);
    return id;
  }

  patch<T extends AnyTable>(table: T, id: string, fields: FieldsOf<T>): void {
    const current = this.get(table, id);
    if (!current) {
      throw new Error(`patch on missing document ${id}`);
    }
    this.write(table, id, current, { ...current, ...fields });
  }

  replace<T extends AnyTable>(table: T, id: string, value: FieldsOf<T>): void {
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

  delete(table: AnyTable, id: string): void {
    const codec = codecOf(table);
    const { sql } = this.db;
    vaultRun(
      sql`DELETE FROM ${sql(codec.name)} WHERE ${sql(codec.key)} = ${id}`
    );
    this.db.changed?.(codec.name, id);
  }

  private write(
    table: AnyTable,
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
    const { sql } = this.db;
    const set = Object.fromEntries(
      changed.map((name) => [name, after[name] ?? null])
    );
    vaultRun(
      sql`UPDATE ${sql(codec.name)} SET ${sql.update(set)} WHERE ${sql(codec.key)} = ${id}`
    );
    const openedOnly =
      codec.name === "cards" &&
      changed.length === 1 &&
      changed[0] === "opened_at";
    this.db.changed?.(openedOnly ? "card_opens" : codec.name, id);
  }
}
