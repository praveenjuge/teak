import { Data, Effect, Option, Result, Schema } from "effect";
import { Gunzip } from "fflate";
import { errorMessage } from "../../errors";
import { uuidUnsafe } from "../../services/crypto";
import { newDocumentId } from "../writes/store";
import { type TransactionSync, transact } from "../writes/transaction";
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

/** A backup that can't be restored here, and why, for whoever asked. */
export class BackupRefused extends Data.TaggedError("BackupRefused")<{
  readonly message: string;
}> {}

const refuse = (message: string) => Result.fail(new BackupRefused({ message }));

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

const encodeCell = (value: SqlStorageValue): Cell => {
  if (value === null || typeof value !== "object") {
    return value;
  }
  // Bun's SQLite, in tests, answers a view where the vault answers a buffer.
  const bytes = ArrayBuffer.isView(value)
    ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
    : new Uint8Array(value);
  return { b: Buffer.from(bytes).toString("base64") };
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

export const LAST_BACKUP_KEY = "last_backup";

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

export const backupStillCurrent = (
  last: LastBackup | undefined,
  fingerprint: string,
  now: number
): boolean =>
  last !== undefined &&
  last.fingerprint === fingerprint &&
  now - last.takenAt < BACKUP_MAX_AGE_MS;

export const parseLastBackup = (
  value: string | undefined
): LastBackup | undefined =>
  value === undefined
    ? undefined
    : Option.getOrUndefined(
        Schema.decodeUnknownOption(Schema.fromJsonString(LastBackup))(value)
      );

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

const unreadable = (error: unknown) =>
  new BackupRefused({
    message: `The backup can't be read: ${errorMessage(error)}`,
  });

const parseLine = <A>(line: string): Result.Result<A, BackupRefused> =>
  Result.try({ try: () => JSON.parse(line) as A, catch: unreadable });

/** Unzips a backup and hands `onLine` its lines, until one is refused. */
const eachLine = (
  bytes: Uint8Array,
  onLine: (line: string) => Result.Result<void, BackupRefused>
): Result.Result<void, BackupRefused> =>
  Result.gen(function* () {
    if (bytes.length === 0) {
      return yield* refuse("Not a Teak vault backup");
    }
    const decoder = new TextDecoder();
    let lines: string[] = [];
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
          lines.push(text.slice(start, end));
        }
        start = end + 1;
      }
      rest = text.slice(start);
      if (final && rest.length > 0 && rest.length <= MAX_LINE_CHARS) {
        lines.push(rest);
        rest = "";
      }
    });
    for (let at = 0; at < bytes.length; at += CHUNK) {
      yield* Result.try({
        try: () =>
          gunzip.push(
            bytes.subarray(at, at + CHUNK),
            at + CHUNK >= bytes.length
          ),
        catch: unreadable,
      });
      // Outside the callback, so an error of `onLine`'s own isn't mistaken
      // for a damaged file.
      for (const line of lines) {
        yield* onLine(line);
      }
      lines = [];
      if (rest.length > MAX_LINE_CHARS) {
        return yield* refuse("A line of the backup is too long to be a row");
      }
    }
  });

type BackupLine =
  | Cell[]
  | { c: string[]; t: string }
  | { end: true; rows: Record<string, number> };

export interface BackupContents {
  header: BackupHeader;
  tables: Map<string, { columns: string[]; count: number }>;
}

export const readBackup = (
  bytes: Uint8Array
): Result.Result<BackupContents, BackupRefused> =>
  Result.gen(function* () {
    const read: {
      current: { columns: string[]; count: number } | null;
      end: Record<string, number> | null;
      header: BackupHeader | null;
    } = { current: null, end: null, header: null };
    const tables: BackupContents["tables"] = new Map();
    const take = (line: string) =>
      Result.gen(function* () {
        if (!read.header) {
          const header = yield* parseLine<BackupHeader | null>(line);
          if (
            header?.format !== BACKUP_FORMAT ||
            header.version !== BACKUP_VERSION
          ) {
            return yield* refuse("Not a Teak vault backup");
          }
          read.header = header;
          return;
        }
        const value = yield* parseLine<BackupLine | null>(line);
        if (value === null || typeof value !== "object") {
          return yield* refuse("The backup can't be read: a line isn't a row");
        }
        if (Array.isArray(value)) {
          if (!read.current) {
            return yield* refuse("A backup row comes before its table");
          }
          read.current.count += 1;
        } else if ("end" in value) {
          read.end = value.rows;
        } else {
          read.current = { columns: value.c, count: 0 };
          tables.set(value.t, read.current);
        }
      });
    yield* eachLine(bytes, take);
    const { end, header } = read;
    if (!(header && end)) {
      return yield* refuse("The backup was cut short");
    }
    for (const [table, count] of Object.entries(end)) {
      if (tables.get(table)?.count !== count) {
        return yield* refuse(
          `The backup's ${table} rows don't match its count`
        );
      }
    }
    return { header, tables };
  });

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

/** Replaces the vault's rows with a backup's, in one transaction. */
export const restoreBackup = Effect.fnUntraced(function* (
  sql: Sql,
  transactionSync: TransactionSync,
  bytes: Uint8Array,
  contents: BackupContents,
  appliedMigrations: number,
  now: number
): Effect.fn.Return<RestoreSummary, BackupRefused> {
  if (contents.header.migrations > appliedMigrations) {
    return yield* new BackupRefused({
      message:
        "The backup is from a newer vault than this one: deploy that version first",
    });
  }
  const rows: Record<string, number> = {};
  const skippedTables: string[] = [];
  const droppedColumns: Record<string, string[]> = {};
  let embeddings: EmbeddingReconcile = { reembed: 0, vectorsToDelete: 0 };
  yield* transact(
    transactionSync,
    Effect.gen(function* () {
      const before = vectorLedger(sql);
      const tables = backupTables(sql).filter(
        (table) => !LIVE_TABLES.has(table)
      );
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
      yield* Effect.fromResult(
        eachLine(bytes, (line) => {
          if (header) {
            header = false;
            return Result.void;
          }
          return Result.map(parseLine<BackupLine>(line), (value) => {
            if (Array.isArray(value)) {
              insert?.(value);
            } else if (!("end" in value)) {
              insert = startTable(value.t, value.c);
            }
          });
        })
      );
      embeddings = reconcileEmbeddings(sql, before, now);
    })
  );
  return {
    droppedColumns,
    embeddings,
    rows,
    skippedTables,
    takenAt: contents.header.takenAt,
  };
});

export const accountBackups = (teakUserId: string) =>
  BackupBucket.use((bucket) => bucket.list(backupPrefix(teakUserId)));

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

export const listBackups = (bucket: R2Bucket, teakUserId: string) =>
  runOnBucket(bucket, accountBackups(teakUserId));

export const deleteBackups = (bucket: R2Bucket, teakUserId: string) =>
  runOnBucket(bucket, deleteAccountBackups(teakUserId));
