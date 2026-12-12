import { Effect, Option, Result, Schema } from "effect";
import { Gunzip } from "fflate";
import { uuidUnsafe } from "../../services/crypto";
import { newDocumentId } from "../writes/store";
import { BackupBucket, type BackupBucketError } from "./backupBucket";
import { VAULT_MIGRATIONS_TABLE } from "./vaultMigrations";

export const BACKUP_FORMAT = "teak-vault-backup";
export const BACKUP_VERSION = 1;
export const BACKUP_TASK = "backupVault";
export const MAX_BACKUP_BYTES = 64 * 1024 * 1024;
const LIVE_TABLES = new Set(["vault_meta"]);

type Sql = Pick<SqlStorage, "exec">;
type Cell = string | number | null | { b: string };

export interface BackupHeader {
  format: typeof BACKUP_FORMAT;
  migrations: number;
  takenAt: number;
  teakUserId: string;
  version: typeof BACKUP_VERSION;
}

export interface BackupSummary {
  bytes: number;
  key: string;
  rows: Record<string, number>;
  takenAt: number;
}

export interface RestoreSummary {
  droppedColumns: Record<string, string[]>;
  embeddings: EmbeddingReconcile;
  rows: Record<string, number>;
  skippedTables: string[];
  takenAt: number;
}

export interface EmbeddingReconcile {
  reembed: number;
  vectorsToDelete: number;
}

export class BackupRefused extends Error {
  override name = "BackupRefused";
}

export const backupPrefix = (teakUserId: string) => `vaults/${teakUserId}/`;

export const backupKey = (teakUserId: string, takenAt: number) =>
  `${backupPrefix(teakUserId)}${new Date(takenAt).toISOString().replaceAll(":", "-")}-${uuidUnsafe().slice(0, 8)}.ndjson.gz`;

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

export const backupTables = (sql: Sql): string[] => {
  const tables = sql
    .exec<{ name: string; sql: string | null }>(
      "SELECT name, sql FROM sqlite_master WHERE type = 'table' ORDER BY name"
    )
    .toArray();
  const virtual = tables
    .filter((table) => /^CREATE VIRTUAL TABLE/i.test(table.sql ?? ""))
    .map((table) => table.name);
  return tables
    .map((table) => table.name)
    .filter(
      (name) =>
        !(
          name.startsWith("sqlite_") ||
          name.startsWith("_cf_") ||
          name === "__drizzle_migrations" ||
          name === VAULT_MIGRATIONS_TABLE ||
          virtual.some((v) => name === v || name.startsWith(`${v}_`))
        )
    );
};

const columnsOf = (sql: Sql, table: string): string[] =>
  sql
    .exec<{ name: string }>(`PRAGMA table_info(${quote(table)})`)
    .toArray()
    .map((column) => column.name);

const encodeCell = (value: unknown): Cell => {
  if (value === null || typeof value === "string") {
    return value;
  }
  if (typeof value === "number") {
    return value;
  }
  if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
    const bytes =
      value instanceof ArrayBuffer
        ? new Uint8Array(value)
        : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    return { b: Buffer.from(bytes).toString("base64") };
  }
  throw new Error(`A vault cell of type ${typeof value} can't be backed up`);
};

const decodeCell = (cell: Cell): string | number | null | ArrayBuffer => {
  if (cell === null || typeof cell !== "object") {
    return cell;
  }
  const bytes = Buffer.from(cell.b, "base64");
  return bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength
  ) as ArrayBuffer;
};

const PAGE = 500;
const CHUNK = 64 * 1024;
const MAX_LINE_CHARS = 32 * 1024 * 1024;

const joined = (parts: Uint8Array[], length: number) => {
  const whole = new Uint8Array(length);
  let at = 0;
  for (const part of parts) {
    whole.set(part, at);
    at += part.length;
  }
  return whole;
};

/** The backup's NDJSON in chunks of about CHUNK characters; fills `rows`. */
function* backupChunks(
  sql: Sql,
  header: BackupHeader,
  rows: Record<string, number>
): Generator<string> {
  let pending = "";
  const line = (value: unknown) => {
    pending += `${JSON.stringify(value)}\n`;
  };
  line(header);
  for (const table of backupTables(sql)) {
    const columns = columnsOf(sql, table);
    line({ c: columns, t: table });
    const select = `SELECT rowid AS "__backup_rowid", ${columns.map(quote).join(", ")} FROM ${quote(table)} WHERE "__backup_rowid" > ? ORDER BY "__backup_rowid" LIMIT ${PAGE}`;
    let after = Number.MIN_SAFE_INTEGER;
    let count = 0;
    while (true) {
      const page = Array.from(sql.exec(select, after).raw());
      for (const [rowid, ...cells] of page) {
        line(cells.map(encodeCell));
        after = rowid as number;
        if (pending.length >= CHUNK) {
          yield pending;
          pending = "";
        }
      }
      count += page.length;
      if (page.length < PAGE) {
        break;
      }
    }
    rows[table] = count;
  }
  line({ end: true, rows });
  yield pending;
}

/**
 * The vault in `sql` as a gzipped NDJSON backup, compressed by the runtime's
 * own gzip as it's read. It awaits the compressor between chunks, so run it
 * with the vault's input gate closed for a backup of one moment.
 */
export const writeBackup = Effect.fnUntraced(function* (
  sql: Sql,
  header: BackupHeader
) {
  const gzip = new CompressionStream("gzip");
  const writer = gzip.writable.getWriter();
  const reader = gzip.readable.getReader();
  const encoder = new TextEncoder();
  const rows: Record<string, number> = {};
  const compress = Effect.gen(function* () {
    for (const chunk of backupChunks(sql, header, rows)) {
      yield* Effect.promise(() => writer.write(encoder.encode(chunk)));
    }
    yield* Effect.promise(() => writer.close());
  });
  const collect = Effect.gen(function* () {
    const parts: Uint8Array[] = [];
    let length = 0;
    while (true) {
      const { done, value } = yield* Effect.promise(() => reader.read());
      if (done) {
        return joined(parts, length);
      }
      length += value.length;
      if (length > MAX_BACKUP_BYTES) {
        yield* Effect.promise(() => reader.cancel().catch(() => undefined));
        return yield* Effect.die(
          new Error(
            `The vault's backup is past ${MAX_BACKUP_BYTES} bytes compressed`
          )
        );
      }
      parts.push(value);
    }
  });
  const [, bytes] = yield* Effect.all([compress, collect], {
    concurrency: 2,
  });
  return { bytes, rows };
});

/** `vault_meta`'s key for the last nightly backup: its fingerprint and time. */
export const LAST_BACKUP_KEY = "last_backup";

/**
 * A nightly backup is taken at least this often, changed or not, so the
 * bucket's 30-day expiry always leaves several.
 */
export const BACKUP_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const LastBackup = Schema.Struct({
  fingerprint: Schema.String,
  takenAt: Schema.Number,
});
export type LastBackup = typeof LastBackup.Type;

/**
 * What would change in a backup, summed up by SQLite itself: each table's
 * row count and last rowid, the total length of each column, and the totals
 * of its `*_at` columns (whole milliseconds, so an edit that stamps one moves
 * its total). No row reaches JavaScript, so it costs far less than writing
 * the backup. An edit that moves none of these (a value swapped in place for
 * one as long, with no timestamp) goes unseen until the next change or the
 * weekly backup (BACKUP_MAX_AGE_MS). `vault_meta` is left out: restores keep
 * the vault's own, and the last backup is noted there.
 */
export const backupFingerprint = (sql: Sql): string => {
  const withoutRowid = new Set(
    sql
      .exec<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND sql LIKE '%WITHOUT ROWID%'"
      )
      .toArray()
      .map((table) => table.name)
  );
  return backupTables(sql)
    .filter((table) => !LIVE_TABLES.has(table))
    .map((table) => {
      const columns = columnsOf(sql, table);
      const totals = [
        "count(*)",
        ...(withoutRowid.has(table) ? [] : ["max(rowid)"]),
        ...columns.map((column) => `total(length(${quote(column)}))`),
        ...columns
          .filter((column) => column.endsWith("_at"))
          .map((column) => `total(${quote(column)})`),
      ];
      const [values] = Array.from(
        sql.exec(`SELECT ${totals.join(", ")} FROM ${quote(table)}`).raw()
      );
      return `${table}:${(values ?? []).join(",")}`;
    })
    .join(";");
};

/** Whether `last` still covers a vault whose fingerprint is `fingerprint`. */
export const backupStillCurrent = (
  last: LastBackup | undefined,
  fingerprint: string,
  now: number
): boolean =>
  last !== undefined &&
  last.fingerprint === fingerprint &&
  now - last.takenAt < BACKUP_MAX_AGE_MS;

/** The last backup `vault_meta` noted, if one is there and readable. */
export const parseLastBackup = (
  value: string | undefined
): LastBackup | undefined =>
  value === undefined
    ? undefined
    : Option.getOrUndefined(
        Schema.decodeUnknownOption(Schema.fromJsonString(LastBackup))(value)
      );

/** Stores the backup's bytes with its header as metadata, retried twice. */
export const storeBackup = (
  key: string,
  bytes: Uint8Array,
  header: BackupHeader
) =>
  BackupBucket.use((bucket) =>
    bucket.write(key, bytes, {
      customMetadata: {
        migrations: String(header.migrations),
        takenAt: String(header.takenAt),
      },
      httpMetadata: { contentType: "application/gzip" },
    })
  );

const eachLine = (bytes: Uint8Array, onLine: (line: string) => void) => {
  if (bytes.length === 0) {
    throw new BackupRefused("Not a Teak vault backup");
  }
  const decoder = new TextDecoder();
  let rest = "";
  const gunzip = new Gunzip((chunk, final) => {
    const text = rest + decoder.decode(chunk, { stream: !final });
    let start = 0;
    for (
      let end = text.indexOf("\n");
      end !== -1;
      end = text.indexOf("\n", start)
    ) {
      if (end > start) {
        onLine(text.slice(start, end));
      }
      start = end + 1;
    }
    rest = text.slice(start);
    if (rest.length > MAX_LINE_CHARS) {
      throw new BackupRefused("A line of the backup is too long to be a row");
    }
    if (final && rest.length > 0) {
      onLine(rest);
      rest = "";
    }
  });
  for (let at = 0; at < bytes.length; at += CHUNK) {
    gunzip.push(bytes.subarray(at, at + CHUNK), at + CHUNK >= bytes.length);
  }
};

type BackupLine =
  | Cell[]
  | { c: string[]; t: string }
  | { end: true; rows: Record<string, number> };

export interface BackupContents {
  header: BackupHeader;
  tables: Map<string, { columns: string[]; count: number }>;
}

export const readBackup = (bytes: Uint8Array): BackupContents => {
  const read: {
    current: { columns: string[]; count: number } | null;
    end: Record<string, number> | null;
    header: BackupHeader | null;
  } = { current: null, end: null, header: null };
  const tables: BackupContents["tables"] = new Map();
  const take = (line: string) => {
    if (!read.header) {
      const header = JSON.parse(line) as BackupHeader | null;
      if (
        header?.format !== BACKUP_FORMAT ||
        header.version !== BACKUP_VERSION
      ) {
        throw new BackupRefused("Not a Teak vault backup");
      }
      read.header = header;
      return;
    }
    const value = JSON.parse(line) as BackupLine;
    if (Array.isArray(value)) {
      if (!read.current) {
        throw new BackupRefused("A backup row comes before its table");
      }
      read.current.count += 1;
    } else if ("end" in value) {
      read.end = value.rows;
    } else {
      read.current = { columns: value.c, count: 0 };
      tables.set(value.t, read.current);
    }
  };
  const attempt = Result.try(() => eachLine(bytes, take));
  if (Result.isFailure(attempt)) {
    const error = attempt.failure;

    if (error instanceof BackupRefused) {
      throw error;
    }
    throw new BackupRefused(
      `The backup can't be read: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  const { end, header } = read;
  if (!(header && end)) {
    throw new BackupRefused("The backup was cut short");
  }
  for (const [table, count] of Object.entries(end)) {
    if (tables.get(table)?.count !== count) {
      throw new BackupRefused(
        `The backup's ${table} rows don't match its count`
      );
    }
  }
  return { header, tables };
};

export interface LedgerRow extends Record<string, SqlStorageValue> {
  card_id: string;
  shard: number;
}

export const vectorLedger = (sql: Sql): LedgerRow[] =>
  sql
    .exec<LedgerRow>(
      "SELECT card_id, shard FROM card_embeddings WHERE shard IS NOT NULL"
    )
    .toArray();

export const reconcileEmbeddings = (
  sql: Sql,
  before: LedgerRow[],
  now: number
): EmbeddingReconcile => {
  const reembed = sql
    .exec<{ n: number }>(
      "SELECT count(*) AS n FROM card_embeddings WHERE pending_vector_delete_at IS NULL"
    )
    .one().n;
  sql.exec(
    "UPDATE card_embeddings SET hash = NULL, due_at = ?, lease_until = NULL, attempts = NULL, last_error = NULL WHERE pending_vector_delete_at IS NULL",
    now
  );
  const kept = new Set(
    sql
      .exec<{ card_id: string }>("SELECT card_id FROM card_embeddings")
      .toArray()
      .map((row) => row.card_id)
  );
  let vectorsToDelete = 0;
  for (const row of before) {
    if (kept.has(row.card_id)) {
      continue;
    }
    kept.add(row.card_id);
    sql.exec(
      "INSERT INTO card_embeddings (id, creation_time, card_id, shard, pending_vector_delete_at) VALUES (?, ?, ?, ?, ?)",
      newDocumentId(),
      now,
      row.card_id,
      row.shard,
      now
    );
    vectorsToDelete += 1;
  }
  return { reembed, vectorsToDelete };
};

export const restoreBackup = (
  sql: Sql,
  transactionSync: (fn: () => void) => void,
  bytes: Uint8Array,
  contents: BackupContents,
  appliedMigrations: number,
  now: number
): RestoreSummary => {
  if (contents.header.migrations > appliedMigrations) {
    throw new BackupRefused(
      "The backup is from a newer vault than this one: deploy that version first"
    );
  }
  const rows: Record<string, number> = {};
  const skippedTables: string[] = [];
  const droppedColumns: Record<string, string[]> = {};
  let embeddings: EmbeddingReconcile = { reembed: 0, vectorsToDelete: 0 };
  transactionSync(() => {
    const before = vectorLedger(sql);
    const tables = backupTables(sql).filter((table) => !LIVE_TABLES.has(table));
    for (const table of tables) {
      sql.exec(`DELETE FROM ${quote(table)}`);
    }
    let insert: ((row: Cell[]) => void) | null = null;
    const startTable = (table: string, columns: string[]) => {
      if (LIVE_TABLES.has(table)) {
        return null;
      }
      if (!tables.includes(table)) {
        skippedTables.push(table);
        return null;
      }
      const present = new Set(columnsOf(sql, table));
      const kept = columns
        .map((column, index) => ({ column, index }))
        .filter(({ column }) => present.has(column));
      const dropped = columns.filter((column) => !present.has(column));
      if (dropped.length) {
        droppedColumns[table] = dropped;
      }
      rows[table] = contents.tables.get(table)?.count ?? 0;
      const statement = `INSERT INTO ${quote(table)} (${kept.map(({ column }) => quote(column)).join(", ")}) VALUES (${kept.map(() => "?").join(", ")})`;
      return (row: Cell[]) => {
        sql.exec(
          statement,
          ...kept.map(({ index }) => decodeCell(row[index] ?? null))
        );
      };
    };
    let header = true;
    eachLine(bytes, (line) => {
      if (header) {
        header = false;
        return;
      }
      const value = JSON.parse(line) as BackupLine;
      if (Array.isArray(value)) {
        insert?.(value);
      } else if (!("end" in value)) {
        insert = startTable(value.t, value.c);
      }
    });
    embeddings = reconcileEmbeddings(sql, before, now);
  });
  return {
    droppedColumns,
    embeddings,
    rows,
    skippedTables,
    takenAt: contents.header.takenAt,
  };
};

/** The account's backups, oldest first. */
export const accountBackups = (teakUserId: string) =>
  BackupBucket.use((bucket) => bucket.list(backupPrefix(teakUserId)));

/** Deletes every backup of the account; how many there were. */
export const deleteAccountBackups = Effect.fn("deleteAccountBackups")(
  function* (teakUserId: string) {
    const bucket = yield* BackupBucket;
    const keys = (yield* bucket.list(backupPrefix(teakUserId))).map(
      (backup) => backup.key
    );
    yield* bucket.remove(keys);
    return keys.length;
  }
);

/** A bucket failure rejects as the binding threw, for Promise callers. */
const runOnBucket = <A>(
  bucket: R2Bucket | undefined,
  effect: Effect.Effect<A, BackupBucketError, BackupBucket>
): Promise<A> =>
  Effect.runPromise(
    effect.pipe(
      Effect.catchTag("BackupBucketFailed", (failed) =>
        Effect.die(failed.cause)
      ),
      Effect.provide(BackupBucket.layer(bucket))
    )
  );

/** `accountBackups`, for code that isn't on Effect yet. */
export const listBackups = (bucket: R2Bucket, teakUserId: string) =>
  runOnBucket(bucket, accountBackups(teakUserId));

/** `deleteAccountBackups`, for code that isn't on Effect yet. */
export const deleteBackups = (bucket: R2Bucket, teakUserId: string) =>
  runOnBucket(bucket, deleteAccountBackups(teakUserId));
