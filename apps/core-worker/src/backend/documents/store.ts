import type { D1Client } from "@effect/sql-d1";
import { Effect, Result } from "effect";
import type { Row, SqlValue, TableCodec } from "./codec";

// Writing encoded rows, to a vault's synchronous SQLite (`ctx.storage.sql`)
// or to D1. Both speak the same SQL; only how a statement runs differs.

const quote = (name: string) => `"${name}"`;

const upsertStatement = (codec: TableCodec) => {
  const names = codec.columns.map((column) => column.column);
  const table = quote(codec.name);
  const updated = names.filter((name) => name !== codec.key);
  return {
    names,
    sql: `INSERT INTO ${table} (${names.map(quote).join(", ")}) VALUES (${names.map(() => "?").join(", ")}) ON CONFLICT (${quote(codec.key)}) DO UPDATE SET ${updated.map((name) => `${quote(name)} = excluded.${quote(name)}`).join(", ")} WHERE ${updated.map((name) => `${table}.${quote(name)} IS NOT excluded.${quote(name)}`).join(" OR ")}`,
  };
};

export interface FailedRow {
  error: string;
  id: string;
}

export interface WriteResult {
  failed: FailedRow[];
  written: number;
}

const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

const rowId = (codec: TableCodec, row: Row) => String(row[codec.key]);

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
      const attempted = Result.try(() => {
        sql.exec(upsert, ...names.map((name) => row[name] ?? null));
        result.written += changes(sql);
      });
      if (Result.isFailure(attempted)) {
        const error = attempted.failure;
        result.failed.push({ id: rowId(codec, row), error: message(error) });
      }
    }
    return result;
  },
};

/**
 * The rows of a table in the global database. D1 runs a batch as one
 * transaction, so a refused row fails the batch; the rows then go one by one
 * to find it.
 */
export const globalStore = {
  /** Upserts `rows` into D1; a row D1 refuses is reported, never thrown. */
  write: Effect.fn("globalStore.write")(function* (
    sql: D1Client.D1Client,
    codec: TableCodec,
    rows: Row[]
  ): Effect.fn.Return<Pick<WriteResult, "failed">> {
    if (rows.length === 0) {
      return { failed: [] };
    }
    const { names, sql: upsert } = upsertStatement(codec);
    const statements = rows.map((row) =>
      sql.unsafe(
        upsert,
        names.map((name) => row[name] ?? null)
      )
    );
    const failed = yield* sql.batch(statements).pipe(
      Effect.as<FailedRow[]>([]),
      Effect.catch(() =>
        Effect.forEach(statements, (statement, index) =>
          statement.pipe(
            Effect.match({
              onFailure: ({ cause }) => [
                { id: rowId(codec, rows[index] ?? {}), error: message(cause) },
              ],
              onSuccess: (): FailedRow[] => [],
            })
          )
        ).pipe(Effect.map((outcomes) => outcomes.flat()))
      )
    );
    return { failed };
  }),
};
