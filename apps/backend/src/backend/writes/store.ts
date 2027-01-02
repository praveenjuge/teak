import type { Doc, TableName } from "../documents/model";
import { Effect } from "effect";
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

// Document writes on a vault's SQLite, encoded with the table codec, so a
// written row reads back as the document it was. A patch writes only the
// columns it changes (FTS5 re-indexes only changed text). No call waits: writes
// run in a transaction.

const CODECS = new Map<AnyTable, TableCodec>();

const codecOf = (table: AnyTable): TableCodec => {
  let codec = CODECS.get(table);
  if (!codec) {
    codec = tableCodec(table);
    CODECS.set(table, codec);
  }
  return codec;
};

/** Card columns that say it was looked at: apps needn't read the card again. */
const SEEN_COLUMNS: ReadonlySet<string> = new Set([
  "opened_at",
  "revisited_at",
]);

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

/** A rate limit's row, the one kept without a document model. */
export type RateLimitDoc = Record<"creationTime" | "ts" | "value", number> & {
  id: string;
};

/**
 * What a vault read may answer with: a table's own document, whole. A shape
 * written by hand at the call would compile with a field no row has.
 */
export type VaultDoc = Doc<TableName> | RateLimitDoc;

export type FieldsOf<T extends AnyTable> = {
  [K in Exclude<FieldOf<T>, "id" | "creationTime" | "seq">]?: unknown;
};

const withoutUndefined = (document: Fields): StoredDocument =>
  Object.fromEntries(
    Object.entries(document).filter(([, value]) => value !== undefined)
  );

const encode = (
  codec: TableCodec,
  document: StoredDocument
): Effect.Effect<Row> => {
  const encoded = encodeDocument(codec, document);
  return "error" in encoded
    ? Effect.die(new Error(`${codec.name}: ${encoded.error}`))
    : Effect.succeed(encoded.row);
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

  all<D extends VaultDoc>(
    table: AnyTable,
    rest?: Fragment
  ): Effect.Effect<D[]> {
    const { sql } = this.db;
    const codec = codecOf(table);
    return Effect.map(
      vaultRows<Row>(
        sql<Row>`SELECT * FROM ${sql(codec.name)} ${rest ?? sql``}`
      ),
      (rows) => rows.map((row) => decodeRow(codec, row) as D)
    );
  }

  first<D extends VaultDoc>(
    table: AnyTable,
    rest?: Fragment
  ): Effect.Effect<D | null> {
    return Effect.map(this.all<D>(table, rest), (found) => found[0] ?? null);
  }

  get<D extends VaultDoc>(
    table: AnyTable,
    id: string
  ): Effect.Effect<D | null> {
    const { sql } = this.db;
    return this.first<D>(
      table,
      sql`WHERE ${sql(codecOf(table).key)} = ${id} LIMIT 1`
    );
  }

  insert<T extends AnyTable>(
    table: T,
    fields: FieldsOf<T>
  ): Effect.Effect<string> {
    return Effect.gen({ self: this }, function* () {
      const codec = codecOf(table);
      const id = newDocumentId();
      const row = yield* encode(codec, {
        ...withoutUndefined(fields),
        id,
        creationTime: nextCreationTime(this.now()),
      });
      const { sql } = this.db;
      yield* vaultRun(sql`INSERT INTO ${sql(codec.name)} ${sql.insert(row)}`);
      this.db.changed?.(codec.name, id);
      return id;
    });
  }

  patch<T extends AnyTable>(
    table: T,
    id: string,
    fields: FieldsOf<T>
  ): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      const current = yield* this.get(table, id);
      if (!current) {
        return yield* Effect.die(new Error(`patch on missing document ${id}`));
      }
      yield* this.write(table, id, current, { ...current, ...fields });
    });
  }

  replace<T extends AnyTable>(
    table: T,
    id: string,
    value: FieldsOf<T>
  ): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      const current = yield* this.get(table, id);
      if (!current) {
        return yield* Effect.die(
          new Error(`replace on missing document ${id}`)
        );
      }
      yield* this.write(table, id, current, {
        ...value,
        id: current.id,
        creationTime: current.creationTime,
      });
    });
  }

  delete(table: AnyTable, id: string): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      const codec = codecOf(table);
      const { sql } = this.db;
      yield* vaultRun(
        sql`DELETE FROM ${sql(codec.name)} WHERE ${sql(codec.key)} = ${id}`
      );
      this.db.changed?.(codec.name, id);
    });
  }

  private write(
    table: AnyTable,
    id: string,
    current: StoredDocument,
    next: Fields
  ): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      const codec = codecOf(table);
      const before = yield* encode(codec, current);
      const after = yield* encode(codec, withoutUndefined(next));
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
      yield* vaultRun(
        sql`UPDATE ${sql(codec.name)} SET ${sql.update(set)} WHERE ${sql(codec.key)} = ${id}`
      );
      const seenOnly =
        codec.name === "cards" &&
        changed.every((name) => SEEN_COLUMNS.has(name));
      this.db.changed?.(seenOnly ? "card_opens" : codec.name, id);
    });
  }
}
