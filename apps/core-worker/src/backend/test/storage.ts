import { Database } from "bun:sqlite";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { drizzle as drizzleD1 } from "drizzle-orm/d1";
import { globalHandle } from "../../services/globalDatabase";
import type { Row } from "../documents/codec";
import { vaultStore } from "../documents/store";
import { codecFor, documentTable } from "../documents/tables";
import type { Env } from "../env";
import * as globalSchema from "../global/schema";
import type { VaultDb } from "../reads/context";
import * as vaultSchema from "../vault/schema";
import { UserVault } from "../vault/userVault";
import { vaultSqlClient } from "../vault/vaultStorage";

// The storage the backend runs on, over bun:sqlite: a Durable Object's state
// (the SQL cursor and transaction calls Drizzle and the vault make, and the
// constructor's blockConcurrencyWhile) and a D1 binding (the prepare, bind,
// run, all and batch calls the copy makes).

type Params = (string | number | null)[];

/** A Durable Object's state over `db`. */
export const fakeState = (db: Database) => {
  let woken: Promise<unknown> = Promise.resolve();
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
      transaction: async <T>(
        fn: (txn: { rollback: () => void }) => Promise<T>
      ): Promise<T> => {
        db.run("BEGIN");
        let rolledBack = false;
        try {
          const result = await fn({
            rollback: () => {
              rolledBack = true;
            },
          });
          db.run(rolledBack ? "ROLLBACK" : "COMMIT");
          return result;
        } catch (error) {
          db.run("ROLLBACK");
          throw error;
        }
      },
      // Local workerd's placeholder: there's no point-in-time recovery here.
      getCurrentBookmark: () =>
        Promise.resolve(
          "00000000-00000000-00000000-00000000000000000000000000000000"
        ),
      // Takes the bookmark and changes nothing, as local workerd can't.
      onNextSessionRestoreBookmark: () => Promise.resolve("undo-bookmark"),
      getAlarm: () => Promise.resolve(alarm),
      setAlarm: (at: number) => {
        alarm = at;
        return Promise.resolve();
      },
    },
    blockConcurrencyWhile: (fn: () => Promise<unknown>) => {
      woken = fn();
      return woken;
    },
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
export const wakeVaultWithState = async (
  db: Database,
  env: Partial<Env> = {}
) => {
  const fake = fakeState(db);
  const vault = new UserVault(
    fake.state as unknown as DurableObjectState,
    env as Env
  );
  await fake.woken();
  return { alarm: fake.alarm, vault };
};

/** A UserVault over `db`, once it has woken and migrated. */
export const wakeVault = async (db: Database, env: Partial<Env> = {}) =>
  (await wakeVaultWithState(db, env)).vault;

/** The vault handle reads and writes use, over a woken vault's `db`. */
export const testVault = (db: Database): VaultDb =>
  Object.assign(drizzle(db, { schema: vaultSchema }), {
    sql: vaultSqlClient(
      fakeState(db).state.storage as unknown as DurableObjectStorage
    ),
  }) as unknown as VaultDb;

/** A D1 database over `db`. A batch is one transaction, as on D1. */
export const fakeD1 = (db: Database) => {
  const statement = (sql: string, params: Params = []) => ({
    sql,
    params,
    bind: (...values: Params) => statement(sql, values),
    all: async () => ({
      results: db.query(sql).all(...params),
      success: true,
      meta: {},
    }),
    first: async () => db.query(sql).get(...params),
    // Drizzle's D1 driver reads selected rows as arrays of values.
    raw: async () => db.query(sql).values(...params),
    run: async () => ({
      results: [],
      success: true,
      meta: { changes: db.query(sql).run(...params).changes },
    }),
  });
  type Statement = ReturnType<typeof statement>;
  return {
    prepare: (sql: string) => statement(sql),
    batch: async (statements: Statement[]) =>
      db.transaction(() =>
        statements.map((s) => ({
          results: [],
          success: true,
          meta: { changes: db.query(s.sql).run(...s.params).changes },
        }))
      )(),
  } as unknown as D1Database;
};

/**
 * A test's handle on D1 `teak-global`: the backend's `GlobalDb` (Effect SQL)
 * plus Drizzle, for a test to set up and read rows.
 */
export const testGlobal = (d1: D1Database) =>
  Object.assign(drizzleD1(d1, { schema: globalSchema }), globalHandle(d1));

/** An empty D1 `teak-global` with every migration applied. */
export const migratedGlobalDb = () => {
  const sqlite = new Database(":memory:");
  migrate(drizzle(sqlite), {
    migrationsFolder: join(import.meta.dir, "../../../migrations/global"),
  });
  return sqlite;
};
