import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import type { Env } from "../env";
import { UserVault, VAULT_MIGRATIONS } from "./userVault";

// A Durable Object's state over bun:sqlite: the SQL cursor and transaction
// calls Drizzle makes, and the constructor's blockConcurrencyWhile.
const fakeState = (db: Database) => {
  let woken: Promise<unknown> = Promise.resolve();
  const exec = (query: string, ...params: unknown[]) => {
    const rows = db.query(query).all(...(params as never[])) as Record<
      string,
      unknown
    >[];
    return {
      toArray: () => rows,
      raw: () => ({ toArray: () => rows.map((row) => Object.values(row)) }),
      one: () => rows[0],
      next: () => ({ value: rows[0], done: rows.length === 0 }),
    };
  };
  const state = {
    storage: {
      sql: { exec },
      transactionSync: <T>(fn: () => T): T => db.transaction(fn)(),
    },
    blockConcurrencyWhile: (fn: () => Promise<unknown>) => {
      woken = fn();
      return woken;
    },
  };
  return { state, woken: () => woken };
};

const wake = async (db: Database) => {
  const { state, woken } = fakeState(db);
  const vault = new UserVault(
    state as unknown as DurableObjectState,
    {} as Env
  );
  await woken();
  return vault;
};

const createdAt = (db: Database) =>
  (
    db.query("SELECT value FROM vault_meta WHERE key = 'created_at'").get() as {
      value: string;
    }
  ).value;

describe("UserVault", () => {
  test("applies every bundled migration when it first wakes", async () => {
    const db = new Database(":memory:");
    const vault = await wake(db);
    expect(vault.appliedMigrations()).toBe(VAULT_MIGRATIONS);
    expect(Number(createdAt(db))).toBeGreaterThan(0);
  });

  test("wakes again without migrating twice or forgetting when it began", async () => {
    const db = new Database(":memory:");
    await wake(db);
    const first = createdAt(db);
    const vault = await wake(db);
    expect(vault.appliedMigrations()).toBe(VAULT_MIGRATIONS);
    expect(createdAt(db)).toBe(first);
  });
});
