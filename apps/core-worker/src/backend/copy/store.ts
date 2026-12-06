import {
  type Digest,
  decodeRow,
  documentHash,
  type Row,
  type SqlValue,
  type TableCodec,
  tableDigest,
} from "./codec";

// Writing copied rows and reading them back, for both homes: a vault's
// synchronous SQLite (`ctx.storage.sql`) and D1. Both speak the same SQL;
// only how a statement runs differs.

const quote = (name: string) => `"${name}"`;

/**
 * Inserts a row, or updates the stored one only where a column differs, so
 * copying the same document again writes nothing (`changes()` stays 0).
 */
export const upsertStatement = (codec: TableCodec) => {
  const names = codec.columns.map((column) => column.column);
  const table = quote(codec.name);
  const updated = names.filter((name) => name !== codec.key);
  return {
    names,
    sql: `INSERT INTO ${table} (${names.map(quote).join(", ")}) VALUES (${names.map(() => "?").join(", ")}) ON CONFLICT (${quote(codec.key)}) DO UPDATE SET ${updated.map((name) => `${quote(name)} = excluded.${quote(name)}`).join(", ")} WHERE ${updated.map((name) => `${table}.${quote(name)} IS NOT excluded.${quote(name)}`).join(" OR ")}`,
  };
};

const selectStatement = (codec: TableCodec, columns: string, where?: string) =>
  `SELECT ${columns} FROM ${quote(codec.name)}${where ? ` WHERE ${where}` : ""}`;

const allColumns = (codec: TableCodec) =>
  codec.columns.map((column) => quote(column.column)).join(", ");

const deleteStatement = (codec: TableCodec) =>
  `DELETE FROM ${quote(codec.name)} WHERE ${quote(codec.key)} = ?`;

/** A row that couldn't be written or read back, and why. */
export interface FailedRow {
  error: string;
  id: string;
}

export interface WriteResult {
  failed: FailedRow[];
  /** Rows inserted or changed; 0 when every row was already stored. */
  written: number;
}

export interface DigestResult extends Digest {
  /** Stored rows that don't decode back to a document. */
  failed: FailedRow[];
}

const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

const rowId = (codec: TableCodec, row: Row) => String(row[codec.key]);

const digestOf = (codec: TableCodec, rows: Row[]): DigestResult => {
  const entries: [string, string][] = [];
  const failed: FailedRow[] = [];
  for (const row of rows) {
    try {
      entries.push([rowId(codec, row), documentHash(decodeRow(codec, row))]);
    } catch (error) {
      failed.push({ id: rowId(codec, row), error: message(error) });
    }
  }
  return { ...tableDigest(entries), failed };
};

/** The part of `ctx.storage.sql` a vault's copy uses. */
export interface SyncSql {
  exec: (
    query: string,
    ...bindings: SqlValue[]
  ) => { toArray: () => Record<string, SqlValue>[] };
}

const changes = (sql: SyncSql) =>
  Number(sql.exec("SELECT changes() AS changed").toArray()[0]?.changed ?? 0);

/**
 * A vault's rows. Each call runs inside the caller's transaction
 * (`transactionSync`); a row SQLite refuses is reported and the rest still
 * land.
 */
export const vaultStore = {
  write(sql: SyncSql, codec: TableCodec, rows: Row[]): WriteResult {
    const { names, sql: upsert } = upsertStatement(codec);
    const result: WriteResult = { failed: [], written: 0 };
    for (const row of rows) {
      try {
        sql.exec(upsert, ...names.map((name) => row[name] ?? null));
        result.written += changes(sql);
      } catch (error) {
        result.failed.push({ id: rowId(codec, row), error: message(error) });
      }
    }
    return result;
  },

  ids(sql: SyncSql, codec: TableCodec): string[] {
    return sql
      .exec(selectStatement(codec, quote(codec.key)))
      .toArray()
      .map((row) => rowId(codec, row as Row));
  },

  remove(sql: SyncSql, codec: TableCodec, ids: string[]): number {
    let removed = 0;
    for (const id of ids) {
      sql.exec(deleteStatement(codec), id);
      removed += changes(sql);
    }
    return removed;
  },

  /** Every stored row of the table, read back as its document. */
  documents(sql: SyncSql, codec: TableCodec) {
    return (
      sql.exec(selectStatement(codec, allColumns(codec))).toArray() as Row[]
    ).map((row) => decodeRow(codec, row));
  },

  digest(sql: SyncSql, codec: TableCodec): DigestResult {
    return digestOf(
      codec,
      sql.exec(selectStatement(codec, allColumns(codec))).toArray() as Row[]
    );
  },
};

/** The part of a D1 binding the copy uses. */
export type GlobalDb = Pick<D1Database, "batch" | "prepare">;

/** One user's rows in a D1 table, picked by the table's `where` clause. */
export interface GlobalTable {
  codec: TableCodec;
  userId: string;
  where: string;
}

// D1 runs a batch as one transaction, so a refused row fails the batch; the
// rows then go one by one to find it.
const runEach = async (
  db: GlobalDb,
  statements: { id: string; statement: D1PreparedStatement }[]
): Promise<WriteResult> => {
  const result: WriteResult = { failed: [], written: 0 };
  try {
    const answers = await db.batch(statements.map((s) => s.statement));
    for (const answer of answers) {
      result.written += answer.meta.changes ?? 0;
    }
    return result;
  } catch {
    for (const { id, statement } of statements) {
      try {
        result.written += (await statement.run()).meta.changes ?? 0;
      } catch (error) {
        result.failed.push({ id, error: message(error) });
      }
    }
    return result;
  }
};

export const globalStore = {
  async write(
    db: GlobalDb,
    { codec }: GlobalTable,
    rows: Row[]
  ): Promise<WriteResult> {
    if (!rows.length) {
      return { failed: [], written: 0 };
    }
    const { names, sql } = upsertStatement(codec);
    const prepared = db.prepare(sql);
    return await runEach(
      db,
      rows.map((row) => ({
        id: rowId(codec, row),
        statement: prepared.bind(...names.map((name) => row[name] ?? null)),
      }))
    );
  },

  async ids(db: GlobalDb, { codec, userId, where }: GlobalTable) {
    const { results } = await db
      .prepare(selectStatement(codec, quote(codec.key), where))
      .bind(userId)
      .all<Row>();
    return results.map((row) => rowId(codec, row));
  },

  async remove(db: GlobalDb, { codec }: GlobalTable, ids: string[]) {
    if (!ids.length) {
      return 0;
    }
    const prepared = db.prepare(deleteStatement(codec));
    const answers = await db.batch(ids.map((id) => prepared.bind(id)));
    return answers.reduce((sum, answer) => sum + (answer.meta.changes ?? 0), 0);
  },

  /** Every stored row of the user's in the table, read back as its document. */
  async documents(db: GlobalDb, { codec, userId, where }: GlobalTable) {
    const { results } = await db
      .prepare(selectStatement(codec, allColumns(codec), where))
      .bind(userId)
      .all<Row>();
    return results.map((row) => decodeRow(codec, row));
  },

  async digest(
    db: GlobalDb,
    { codec, userId, where }: GlobalTable
  ): Promise<DigestResult> {
    const { results } = await db
      .prepare(selectStatement(codec, allColumns(codec), where))
      .bind(userId)
      .all<Row>();
    return digestOf(codec, results);
  },
};
