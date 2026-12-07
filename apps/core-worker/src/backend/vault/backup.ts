import { Gunzip, Gzip } from "fflate";
import { newDocumentId } from "../writes/store";

// A vault's backup: every row of its own tables, written as gzipped NDJSON
// to the private `VAULT_BACKUPS` bucket. The nightly sweep writes one per
// account (`backupVault`, src/background/sweeps.ts), an operator can take one
// on demand, and either restores into the same account's vault. The vault's
// point-in-time recovery (30 days, built into SQLite Durable Objects) is the
// other way back; a backup is the copy that lives outside the object.
//
// The file is one JSON value per line:
//   {"format":"teak-vault-backup","version":1,...}   the header
//   {"t":"cards","c":["id","title",...]}              a table and its columns
//   ["k57...","A title",...]                          its rows, one per line
//   {"end":true,"rows":{"cards":12,...}}              the row counts
// The last line lets a restore refuse a file that was cut short.
//
// Both ways run without yielding, so no write lands in the middle: the
// backup is gzipped as its rows are read (fflate's synchronous streams), and
// a restore reads the file back inside its transaction. Only the compressed
// file is ever held whole, and a backup past MAX_BACKUP_BYTES fails.

export const BACKUP_FORMAT = "teak-vault-backup";
export const BACKUP_VERSION = 1;
/** The sweep task that writes the nightly backup. */
export const BACKUP_TASK = "backupVault";
/** The largest compressed backup: well inside a Durable Object's memory. */
export const MAX_BACKUP_BYTES = 64 * 1024 * 1024;
/**
 * The vault's own bookkeeping: its owner, whether it serves the account, a
 * deletion under way. A backup keeps a copy; a restore keeps the live rows.
 */
const LIVE_TABLES = new Set(["vault_meta"]);
/**
 * Counts a restore works out again from the rows they count instead of
 * taking the backup's, which an older backup holds spread over shards
 * (`recountCards`).
 */
const RECOUNTED_TABLES = new Set(["folder_card_counts", "user_card_usage"]);
/** Waits between tries when storing a backup fails. */
const STORE_RETRY_MS = [250, 1000];

type Sql = Pick<SqlStorage, "exec">;
type Cell = string | number | null | { b: string };

export interface BackupHeader {
  format: typeof BACKUP_FORMAT;
  /** Vault migrations applied when it was taken. */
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
  /** Columns the backup has that the vault no longer does, by table. */
  droppedColumns: Record<string, string[]>;
  embeddings: EmbeddingReconcile;
  rows: Record<string, number>;
  /** Tables the backup has that the vault no longer does. */
  skippedTables: string[];
  takenAt: number;
}

/** What a restore did to search by meaning's ledger. */
export interface EmbeddingReconcile {
  /** Cards set to embed again. */
  reembed: number;
  /** Vectors of cards the restore took away, queued for deletion. */
  vectorsToDelete: number;
}

/** A backup a restore won't use, as opposed to one it couldn't read. */
export class BackupRefused extends Error {
  override name = "BackupRefused";
}

/** Where an account's backups live in the bucket. */
export const backupPrefix = (teakUserId: string) => `vaults/${teakUserId}/`;

/**
 * A backup's key: its account and when it was taken, sortable by time, with
 * a random end so two taken in the same millisecond don't share one.
 */
export const backupKey = (teakUserId: string, takenAt: number) =>
  `${backupPrefix(teakUserId)}${new Date(takenAt).toISOString().replaceAll(":", "-")}-${crypto.randomUUID().slice(0, 8)}.ndjson.gz`;

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

/**
 * The tables a backup holds: the vault's own. Not SQLite's, Cloudflare's or
 * the migrator's, and not the FTS5 indexes or their shadow tables, which the
 * content tables' triggers rebuild as rows go back in.
 */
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
/** The longest line a restore reads: one row, far past any real one. */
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

/**
 * The vault's backup, gzipped as its rows are read. Runs without yielding,
 * so no write lands between its reads: the file is one consistent snapshot.
 */
export const writeBackup = (
  sql: Sql,
  header: BackupHeader
): { bytes: Uint8Array; rows: Record<string, number> } => {
  const parts: Uint8Array[] = [];
  let length = 0;
  const gzip = new Gzip({ level: 6 }, (chunk) => {
    length += chunk.length;
    if (length > MAX_BACKUP_BYTES) {
      throw new Error(
        `The vault's backup is past ${MAX_BACKUP_BYTES} bytes compressed`
      );
    }
    parts.push(chunk);
  });
  const encoder = new TextEncoder();
  let pending = "";
  const emit = (value: unknown) => {
    pending += `${JSON.stringify(value)}\n`;
    if (pending.length >= CHUNK) {
      gzip.push(encoder.encode(pending));
      pending = "";
    }
  };
  emit(header);
  const rows: Record<string, number> = {};
  for (const table of backupTables(sql)) {
    const columns = columnsOf(sql, table);
    emit({ c: columns, t: table });
    const select = `SELECT rowid AS "__backup_rowid", ${columns.map(quote).join(", ")} FROM ${quote(table)} WHERE "__backup_rowid" > ? ORDER BY "__backup_rowid" LIMIT ${PAGE}`;
    let after = Number.MIN_SAFE_INTEGER;
    let count = 0;
    for (;;) {
      const page = Array.from(sql.exec(select, after).raw());
      for (const [rowid, ...cells] of page) {
        emit(cells.map(encodeCell));
        after = rowid as number;
      }
      count += page.length;
      if (page.length < PAGE) {
        break;
      }
    }
    rows[table] = count;
  }
  emit({ end: true, rows });
  gzip.push(encoder.encode(pending), true);
  return { bytes: joined(parts, length), rows };
};

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Stores the backup at `key`, trying again twice if the bucket fails. */
export const storeBackup = async (
  bucket: R2Bucket,
  key: string,
  bytes: Uint8Array,
  header: BackupHeader
): Promise<void> => {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await bucket.put(key, bytes, {
        customMetadata: {
          migrations: String(header.migrations),
          takenAt: String(header.takenAt),
        },
        httpMetadata: { contentType: "application/gzip" },
      });
      return;
    } catch (error) {
      const wait = STORE_RETRY_MS.at(attempt);
      if (wait === undefined) {
        throw error;
      }
      await pause(wait);
    }
  }
};

/** Each line of a gzipped backup, in order, read without yielding. */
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

/** A backup checked whole: its header, and each table's columns and rows. */
export interface BackupContents {
  header: BackupHeader;
  tables: Map<string, { columns: string[]; count: number }>;
}

/** Reads a stored backup through, refusing one that isn't whole. */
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
  try {
    eachLine(bytes, take);
  } catch (error) {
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

interface LedgerRow extends Record<string, SqlStorageValue> {
  card_id: string;
  shard: number;
  user_id: string;
}

/** The cards search by meaning holds a vector for, and where. */
export const vectorLedger = (sql: Sql): LedgerRow[] =>
  sql
    .exec<LedgerRow>(
      "SELECT card_id, shard, user_id FROM card_embeddings WHERE shard IS NOT NULL"
    )
    .toArray();

/**
 * After a restore the ledger says what the vectors were then, not what the
 * index holds now: every restored card embeds again, and a vector held
 * `before` for a card the restore took away is queued for deletion.
 */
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
      "INSERT INTO card_embeddings (id, creation_time, card_id, user_id, shard, pending_vector_delete_at) VALUES (?, ?, ?, ?, ?, ?)",
      newDocumentId(),
      now,
      row.card_id,
      row.user_id,
      row.shard,
      now
    );
    vectorsToDelete += 1;
  }
  return { reembed, vectorsToDelete };
};

/**
 * The card counts, counted again from the restored rows: the cards out of
 * Trash (the free plan's count) and each folder's cards out of Archive and
 * Trash, as `src/backend/writes/cards/usage.ts` and `folderRows.ts` keep them.
 */
const recountCards = (sql: Sql, teakUserId: string, now: number) => {
  const active = sql
    .exec<{ n: number }>(
      "SELECT count(*) AS n FROM cards WHERE coalesce(is_deleted, 0) = 0"
    )
    .one().n;
  sql.exec(
    "INSERT INTO user_card_usage (id, creation_time, user_id, active_card_count, updated_at) VALUES (?, ?, ?, ?, ?)",
    newDocumentId(),
    now,
    teakUserId,
    active,
    now
  );
  const folders = sql
    .exec<{ id: string; n: number; user_id: string }>(
      "SELECT f.id, f.user_id, (SELECT count(*) FROM folder_cards c WHERE c.folder_id = f.id AND coalesce(c.is_deleted, 0) = 0 AND coalesce(c.is_archived, 0) = 0) AS n FROM folders f"
    )
    .toArray();
  for (const folder of folders) {
    sql.exec(
      "INSERT INTO folder_card_counts (id, creation_time, folder_id, user_id, count) VALUES (?, ?, ?, ?, ?)",
      newDocumentId(),
      now,
      folder.id,
      folder.user_id,
      folder.n
    );
  }
};

/**
 * Puts the vault back as the backup has it, in one transaction: every row
 * of every vault table goes (but the live bookkeeping), the backup's rows go
 * in, the card counts are counted again, and search by meaning is set to
 * catch up. A table or column the vault no longer has is left out and
 * reported; a backup from a newer vault than this one is refused.
 */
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
      if (LIVE_TABLES.has(table) || RECOUNTED_TABLES.has(table)) {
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
    recountCards(sql, contents.header.teakUserId, now);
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

/** An account's backups, oldest first. */
export const listBackups = async (bucket: R2Bucket, teakUserId: string) => {
  const backups: { bytes: number; key: string; uploaded: string }[] = [];
  let cursor: string | undefined;
  do {
    const page = await bucket.list({
      cursor,
      prefix: backupPrefix(teakUserId),
    });
    for (const object of page.objects) {
      backups.push({
        bytes: object.size,
        key: object.key,
        uploaded: object.uploaded.toISOString(),
      });
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return backups;
};

/** Deletes every backup of an account: its deletion's last copy of it. */
export const deleteBackups = async (bucket: R2Bucket, teakUserId: string) => {
  const keys = (await listBackups(bucket, teakUserId)).map(
    (backup) => backup.key
  );
  for (let start = 0; start < keys.length; start += 1000) {
    await bucket.delete(keys.slice(start, start + 1000));
  }
  return keys.length;
};
