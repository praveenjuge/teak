import { Effect, Result } from "effect";
import type { Row, SqlValue, TableCodec } from "./codec";

// Writing encoded rows, to a vault's synchronous SQLite (`ctx.storage.sql`)
// or to D1. Both speak the same SQL; only how a statement runs differs.

const quote = (name: string) => `"${name}"`;

/**
 * Inserts a row, or updates the stored one only where a column differs, so
 * writing the same document again changes nothing (`changes()` stays 0).
 */
const upsertStatement = (codec: TableCodec) => {
  const names = codec.columns.map((column) => column.column);
  const table = quote(codec.name);
  const updated = names.filter((name) => name !== codec.key);
  return {
    names,
    sql: `INSERT INTO ${table} (${names.map(quote).join(", ")}) VALUES (${names.map(() => "?").join(", ")}) ON CONFLICT (${quote(codec.key)}) DO UPDATE SET ${updated.map((name) => `${quote(name)} = excluded.${quote(name)}`).join(", ")} WHERE ${updated.map((name) => `${table}.${quote(name)} IS NOT excluded.${quote(name)}`).join(" OR ")}`,
  };
};

/** A row that couldn't be written, and why. */
export interface FailedRow {
  error: string;
  id: string;
}

export interface WriteResult {
  failed: FailedRow[];
  /** Rows inserted or changed; 0 when every row was already stored. */
  written: number;
}

const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

const rowId = (codec: TableCodec, row: Row) => String(row[codec.key]);

/** The part of `ctx.storage.sql` a vault write uses. */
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

/** The part of a D1 binding a global write uses. */
export type GlobalDb = Pick<D1Database, "batch" | "prepare">;

// D1 runs a batch as one transaction, so a refused row fails the batch; the
// rows then go one by one to find it.
const runEach = (
  db: GlobalDb,
  statements: { id: string; statement: D1PreparedStatement }[]
): Effect.Effect<WriteResult> =>
  Effect.tryPromise(() => db.batch(statements.map((s) => s.statement))).pipe(
    Effect.map(
      (answers): WriteResult => ({
        failed: [],
        written: answers.reduce(
          (sum, answer) => sum + (answer.meta.changes ?? 0),
          0
        ),
      })
    ),
    Effect.catch(() =>
      Effect.forEach(statements, ({ id, statement }) =>
        Effect.tryPromise(() => statement.run()).pipe(
          Effect.match({
            onFailure: ({ cause }) => ({ id, error: message(cause) }),
            onSuccess: (ran) => ran.meta.changes ?? 0,
          })
        )
      ).pipe(
        Effect.map((outcomes) => {
          const result: WriteResult = { failed: [], written: 0 };
          for (const outcome of outcomes) {
            if (typeof outcome === "number") {
              result.written += outcome;
            } else {
              result.failed.push(outcome);
            }
          }
          return result;
        })
      )
    )
  );

export const globalStore = {
  /** Upserts `rows` into D1; a row D1 refuses is reported, never thrown. */
  write(
    db: GlobalDb,
    codec: TableCodec,
    rows: Row[]
  ): Effect.Effect<WriteResult> {
    if (!rows.length) {
      return Effect.succeed({ failed: [], written: 0 });
    }
    return Effect.suspend(() => {
      const { names, sql } = upsertStatement(codec);
      const prepared = db.prepare(sql);
      return runEach(
        db,
        rows.map((row) => ({
          id: rowId(codec, row),
          statement: prepared.bind(...names.map((name) => row[name] ?? null)),
        }))
      );
    }).pipe(Effect.withSpan("globalStore.write"));
  },
};
