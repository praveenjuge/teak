import { Database } from "bun:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Effect } from "effect";
import { globalHandle } from "../../services/globalDatabase";
import type { Row } from "../documents/codec";
import { vaultStore } from "../documents/store";
import { codecFor, documentTable } from "../documents/tables";
import type { Env } from "../env";
import type { GlobalDb, VaultDb } from "../reads/context";
import { type AnyTable, type Column, tableConfig } from "../schema/table";
import { type Fragment, whereClause } from "../vault/sqlExpr";
import { UserVault } from "../vault/userVault";
import { vaultSqlClient } from "../vault/vaultStorage";

// The storage the backend runs on, over bun:sqlite: a Durable Object's state
// (the SQL cursor and transaction calls Effect SQL and the vault make, and the
// constructor's blockConcurrencyWhile) and a D1 binding (the prepare, bind,
// run, all and batch calls the copy makes).

type Params = (string | number | null)[];

/** A Durable Object's state over `db`. */
export const fakeState = (db: Database) => {
  let woken: Promise<unknown> = Effect.runPromise(Effect.void);
  let alarm: number | null = null;
  const exec = (query: string, ...params: unknown[]) => {
    const statement = db.query(query);
    const rows = statement.all(...(params as Params)) as Record<
      string,
      unknown
    >[];
    const { columnNames } = statement;
    return {
      columnNames,
      toArray: () => rows,
      raw: () => {
        const values = rows.map((row) => columnNames.map((name) => row[name]));
        return Object.assign(values[Symbol.iterator](), {
          toArray: () => values,
        });
      },
      one: () => rows[0],
      next: () => ({ value: rows[0], done: rows.length === 0 }),
    };
  };
  const state = {
    storage: {
      sql: { exec },
      transactionSync: <T>(fn: () => T): T => db.transaction(fn)(),
      // The storage's async transaction, as Effect SQL's withTransaction
      // opens it: `rollback()` undoes it, a throw rejects it.
      transaction: <T>(
        fn: (txn: { rollback: () => void }) => Promise<T>
      ): Promise<T> =>
        Effect.runPromise(
          Effect.acquireUseRelease(
            Effect.sync(() => {
              db.run("BEGIN");
              return { rolledBack: false };
            }),
            (txn) =>
              Effect.promise(() =>
                fn({
                  rollback: () => {
                    txn.rolledBack = true;
                  },
                })
              ),
            (txn, exit) =>
              Effect.sync(() =>
                db.run(
                  txn.rolledBack || exit._tag === "Failure"
                    ? "ROLLBACK"
                    : "COMMIT"
                )
              )
          )
        ),
      // Local workerd's placeholder: there's no point-in-time recovery here.
      getCurrentBookmark: () =>
        Effect.runPromise(
          Effect.succeed(
            "00000000-00000000-00000000-00000000000000000000000000000000"
          )
        ),
      // Takes the bookmark and changes nothing, as local workerd can't.
      onNextSessionRestoreBookmark: () =>
        Effect.runPromise(Effect.succeed("undo-bookmark")),
      getAlarm: () => Effect.runPromise(Effect.succeed(alarm)),
      setAlarm: (at: number) =>
        Effect.runPromise(
          Effect.sync(() => {
            alarm = at;
          })
        ),
    },
    blockConcurrencyWhile: (fn: () => Promise<unknown>) => {
      woken = fn();
      return woken;
    },
    // No live sockets in tests (vault/live.ts).
    getWebSockets: (): WebSocket[] => [],
    setWebSocketAutoResponse: () => undefined,
  };
  return { alarm: () => alarm, state, woken: () => woken };
};

/** Writes rows of a vault table straight into a woken vault's `db`. */
export const putVaultRows = (db: Database, table: string, rows: Row[]) => {
  const spec = documentTable(table);
  if (spec?.home !== "vault") {
    throw new Error(`not a vault table: ${table}`);
  }
  const { sql } = fakeState(db).state.storage;
  const result = db.transaction(() =>
    vaultStore.write(sql as unknown as SqlStorage, codecFor(spec), rows)
  )();
  if (result.failed.length) {
    throw new Error(JSON.stringify(result.failed));
  }
};

/** A UserVault over `db` and its state, once it has woken and migrated. */
export const wakeVaultState = Effect.fn("wakeVaultState")(function* (
  db: Database,
  env: Partial<Env> = {}
) {
  const fake = fakeState(db);
  const vault = new UserVault(
    fake.state as unknown as DurableObjectState,
    env as Env
  );
  yield* Effect.promise(fake.woken);
  return { alarm: fake.alarm, vault };
});
export const wakeVaultWithState = (db: Database, env: Partial<Env> = {}) =>
  Effect.runPromise(wakeVaultState(db, env));

/** A UserVault over `db`, once it has woken and migrated. */
export const wakeVault = (db: Database, env: Partial<Env> = {}) =>
  Effect.runPromise(
    Effect.map(wakeVaultState(db, env), (state) => state.vault)
  );

/** The vault handle reads and writes use, over a woken vault's `db`. */
export const testVault = (db: Database): VaultDb => ({
  sql: vaultSqlClient(
    fakeState(db).state.storage as unknown as DurableObjectStorage
  ),
});

/** A D1 database over `db`. A batch is one transaction, as on D1. */
export const fakeD1 = (db: Database) => {
  const statement = (sql: string, params: Params = []) => ({
    sql,
    params,
    bind: (...values: Params) => statement(sql, values),
    all: () =>
      Effect.runPromise(
        Effect.sync(() => ({
          results: db.query(sql).all(...params),
          success: true,
          meta: {},
        }))
      ),
    first: () =>
      Effect.runPromise(Effect.sync(() => db.query(sql).get(...params))),
    // Rows as arrays of values, as D1 answers `raw()`.
    raw: () =>
      Effect.runPromise(Effect.sync(() => db.query(sql).values(...params))),
    run: () =>
      Effect.runPromise(
        Effect.sync(() => ({
          results: [],
          success: true,
          meta: { changes: db.query(sql).run(...params).changes },
        }))
      ),
  });
  type Statement = ReturnType<typeof statement>;
  return {
    prepare: (sql: string) => statement(sql),
    batch: (statements: Statement[]) =>
      Effect.runPromise(
        Effect.sync(() =>
          db.transaction(() =>
            statements.map((s) => ({
              results: [],
              success: true,
              meta: { changes: db.query(s.sql).run(...s.params).changes },
            }))
          )()
        )
      ),
  } as unknown as D1Database;
};

/** A test's handle on D1 `teak-global`: the backend's `GlobalDb`. */
export const testGlobal = (d1: D1Database): GlobalDb => globalHandle(d1);

const fieldValue = (column: Column, value: unknown): unknown => {
  if (value === null || value === undefined) {
    return null;
  }
  if (column.kind === "boolean") {
    return value === 1;
  }
  if (column.kind === "json") {
    return JSON.parse(String(value));
  }
  return value;
};

/**
 * Every row of `table` that `where` picks, keyed by field name, flags as
 * booleans and JSON parsed, NULL as null.
 */
export const selectRows = <R = Record<string, unknown>>(
  db: GlobalDb,
  table: AnyTable,
  where?: Fragment
): Promise<R[]> =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { sql } = db;
      const { columns, name } = tableConfig(table);
      const rows = yield* sql<
        Record<string, unknown>
      >`SELECT * FROM ${sql(name)} ${whereClause(where)}`;
      return rows.map(
        (row) =>
          Object.fromEntries(
            Object.entries(columns).map(([field, column]) => [
              field,
              fieldValue(column, row[column.name]),
            ])
          ) as R
      );
    })
  );

/** Sets fields (by field name) on the rows of `table` that `where` picks. */
export const updateRows = (
  db: GlobalDb,
  table: AnyTable,
  fields: Record<string, unknown>,
  where: Fragment
): Promise<void> =>
  Effect.runPromise(
    Effect.gen(function* () {
      const { sql } = db;
      const { columns, name } = tableConfig(table);
      const set = Object.fromEntries(
        Object.entries(fields).map(([field, value]) => {
          const column = columns[field];
          if (!column) {
            throw new Error(`${name} has no field ${field}`);
          }
          if (typeof value === "boolean") {
            return [column.name, Number(value)];
          }
          return [
            column.name,
            column.kind === "json" ? JSON.stringify(value) : value,
          ];
        })
      );
      yield* sql`UPDATE ${sql(name)} SET ${sql.update(set)} WHERE ${where}`;
    })
  );

/** The SQL statements of a migration file, as wrangler applies them. */
export const migrationStatements = (text: string): string[] =>
  text
    .split("--> statement-breakpoint")
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0);

/** The migration files of `folder` (migrations/global or migrations/vault), in order. */
export const migrationFiles = (folder: "global" | "vault") => {
  const dir = join(import.meta.dir, "../../../migrations", folder);
  return readdirSync(dir)
    .filter((name) => name.endsWith(".sql"))
    .sort()
    .map((name) => ({ name, text: readFileSync(join(dir, name), "utf8") }));
};

/** Applies every migration of `folder` to `sqlite`, in order. */
export const applyMigrations = (
  sqlite: Database,
  folder: "global" | "vault"
) => {
  for (const { text } of migrationFiles(folder)) {
    for (const statement of migrationStatements(text)) {
      sqlite.run(statement);
    }
  }
  return sqlite;
};

/** An empty D1 `teak-global` with every migration applied. */
export const migratedGlobalDb = () =>
  applyMigrations(new Database(":memory:"), "global");
