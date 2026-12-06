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

export const BACKUP_FORMAT = "teak-vault-backup";
export const BACKUP_VERSION = 1;
/** The sweep task that writes the nightly backup. */
export const BACKUP_TASK = "backupVault";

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
  rows: Record<string, number>;
  /** Tables the backup has that the vault no longer does. */
  skippedTables: string[];
  takenAt: number;
}

/** Where an account's backups live in the bucket. */
export const backupPrefix = (teakUserId: string) => `vaults/${teakUserId}/`;

/** A backup's key: its account and when it was taken, sortable by time. */
export const backupKey = (teakUserId: string, takenAt: number) =>
  `${backupPrefix(teakUserId)}${new Date(takenAt).toISOString().replaceAll(":", "-")}.ndjson.gz`;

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

/**
 * Every line of the vault's backup. Runs without yielding, so no write lands
 * between its reads: the lines are one consistent snapshot.
 */
export const backupLines = (
  sql: Sql,
  header: BackupHeader
): { lines: string[]; rows: Record<string, number> } => {
  const lines = [JSON.stringify(header)];
  const rows: Record<string, number> = {};
  for (const table of backupTables(sql)) {
    const columns = columnsOf(sql, table);
    lines.push(JSON.stringify({ c: columns, t: table }));
    const select = `SELECT rowid AS "__backup_rowid", ${columns.map(quote).join(", ")} FROM ${quote(table)} WHERE "__backup_rowid" > ? ORDER BY "__backup_rowid" LIMIT ${PAGE}`;
    let after = Number.MIN_SAFE_INTEGER;
    let count = 0;
    for (;;) {
      const page = Array.from(sql.exec(select, after).raw());
      for (const [rowid, ...cells] of page) {
        lines.push(JSON.stringify(cells.map(encodeCell)));
        after = rowid as number;
      }
      count += page.length;
      if (page.length < PAGE) {
        break;
      }
    }
    rows[table] = count;
  }
  lines.push(JSON.stringify({ end: true, rows }));
  return { lines, rows };
};

/** Gzips the lines and stores them at `key`. */
export const storeBackup = async (
  bucket: R2Bucket,
  key: string,
  lines: string[],
  header: BackupHeader
): Promise<number> => {
  const gzip = new CompressionStream("gzip");
  const writer = gzip.writable.getWriter();
  const encoder = new TextEncoder();
  const write = (async () => {
    for (const line of lines) {
      await writer.write(encoder.encode(`${line}\n`));
    }
    await writer.close();
  })();
  const [bytes] = await Promise.all([
    new Response(gzip.readable).arrayBuffer(),
    write,
  ]);
  await bucket.put(key, bytes, {
    customMetadata: {
      migrations: String(header.migrations),
      takenAt: String(header.takenAt),
    },
    httpMetadata: { contentType: "application/gzip" },
  });
  return bytes.byteLength;
};

interface ParsedTable {
  columns: string[];
  rows: Cell[][];
}

export interface ParsedBackup {
  header: BackupHeader;
  tables: Map<string, ParsedTable>;
}

/** Reads a stored backup back, refusing one that isn't whole. */
export const parseBackup = async (
  body: ReadableStream
): Promise<ParsedBackup> => {
  const text = await new Response(
    body.pipeThrough(new DecompressionStream("gzip"))
  ).text();
  const lines = text.split("\n").filter((line) => line.length > 0);
  const header = JSON.parse(lines[0] ?? "null") as BackupHeader | null;
  if (header?.format !== BACKUP_FORMAT || header.version !== BACKUP_VERSION) {
    throw new Error("Not a Teak vault backup");
  }
  const tables = new Map<string, ParsedTable>();
  let current: ParsedTable | null = null;
  let end: { rows: Record<string, number> } | null = null;
  for (const line of lines.slice(1)) {
    const value = JSON.parse(line) as
      | Cell[]
      | { c: string[]; t: string }
      | { end: true; rows: Record<string, number> };
    if (Array.isArray(value)) {
      if (!current) {
        throw new Error("A backup row comes before its table");
      }
      current.rows.push(value);
    } else if ("end" in value) {
      end = value;
    } else {
      current = { columns: value.c, rows: [] };
      tables.set(value.t, current);
    }
  }
  if (!end) {
    throw new Error("The backup was cut short");
  }
  for (const [table, count] of Object.entries(end.rows)) {
    if (tables.get(table)?.rows.length !== count) {
      throw new Error(`The backup's ${table} rows don't match its count`);
    }
  }
  return { header, tables };
};

/**
 * Puts the vault back as the backup has it: every row of every vault table
 * goes, then the backup's rows go in, in one transaction. A table or column
 * the vault no longer has is left out and reported; a backup from a newer
 * vault than this one is refused.
 */
export const restoreBackup = (
  sql: Sql,
  transactionSync: (fn: () => void) => void,
  backup: ParsedBackup,
  appliedMigrations: number
): RestoreSummary => {
  if (backup.header.migrations > appliedMigrations) {
    throw new Error(
      "The backup is from a newer vault than this one: deploy that version first"
    );
  }
  const rows: Record<string, number> = {};
  const skippedTables: string[] = [];
  const droppedColumns: Record<string, string[]> = {};
  transactionSync(() => {
    const tables = backupTables(sql);
    for (const table of tables) {
      sql.exec(`DELETE FROM ${quote(table)}`);
    }
    for (const [table, { columns, rows: values }] of backup.tables) {
      if (!tables.includes(table)) {
        skippedTables.push(table);
        continue;
      }
      const present = new Set(columnsOf(sql, table));
      const kept = columns
        .map((column, index) => ({ column, index }))
        .filter(({ column }) => present.has(column));
      const dropped = columns.filter((column) => !present.has(column));
      if (dropped.length) {
        droppedColumns[table] = dropped;
      }
      const insert = `INSERT INTO ${quote(table)} (${kept.map(({ column }) => quote(column)).join(", ")}) VALUES (${kept.map(() => "?").join(", ")})`;
      for (const row of values) {
        sql.exec(
          insert,
          ...kept.map(({ index }) => decodeCell(row[index] ?? null))
        );
      }
      rows[table] = values.length;
    }
  });
  return {
    droppedColumns,
    rows,
    skippedTables,
    takenAt: backup.header.takenAt,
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
