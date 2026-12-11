import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { fakeState } from "../test/storage";
import {
  appliedVaultMigrations,
  migrateVault,
  VAULT_MIGRATION_FILES,
  VAULT_MIGRATIONS,
  VAULT_MIGRATIONS_TABLE,
} from "./vaultMigrations";
import { vaultSqlClient } from "./vaultStorage";

const MIGRATIONS = join(import.meta.dir, "../../../migrations/vault");

const run = <A, E>(
  db: Database,
  effect: Effect.Effect<A, E, SqlClient.SqlClient>
) =>
  Effect.runPromise(
    effect.pipe(
      Effect.provideService(
        SqlClient.SqlClient,
        vaultSqlClient(
          fakeState(db).state.storage as unknown as DurableObjectStorage
        )
      )
    )
  );

// A vault as Drizzle's migrator left it after its first `count` migrations.
const drizzleMigrated = (count: number) => {
  const db = new Database(":memory:");
  db.run(
    "CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, hash text NOT NULL, created_at numeric)"
  );
  const journal = JSON.parse(
    readFileSync(join(MIGRATIONS, "meta/_journal.json"), "utf8")
  ) as { entries: { tag: string; when: number }[] };
  for (const entry of journal.entries.slice(0, count)) {
    for (const statement of readFileSync(
      join(MIGRATIONS, `${entry.tag}.sql`),
      "utf8"
    ).split("--> statement-breakpoint")) {
      db.run(statement);
    }
    db.run(
      "INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)",
      [entry.tag, entry.when]
    );
  }
  return db;
};

const ledger = (db: Database) =>
  db
    .query(
      `SELECT migration_id, name FROM ${VAULT_MIGRATIONS_TABLE} ORDER BY migration_id`
    )
    .all() as { migration_id: number; name: string }[];

describe("vault migrations", () => {
  test("migrate an empty vault, once", async () => {
    const db = new Database(":memory:");
    const ran = await run(db, migrateVault);
    expect(ran).toHaveLength(VAULT_MIGRATIONS);
    expect(await run(db, migrateVault)).toEqual([]);
    expect(await run(db, appliedVaultMigrations)).toBe(VAULT_MIGRATIONS);
    expect(
      db
        .query(
          "SELECT count(*) AS n FROM pragma_table_info('cards') WHERE name = 'opened_at'"
        )
        .get()
    ).toEqual({ n: 1 });
  });

  test("adopt a Drizzle-migrated vault's ledger without running anything again", async () => {
    const db = drizzleMigrated(VAULT_MIGRATIONS);
    expect(await run(db, migrateVault)).toEqual([]);
    expect(ledger(db)).toEqual(
      VAULT_MIGRATION_FILES.map(([name], index) => ({
        migration_id: index + 1,
        name,
      }))
    );
  });

  test("run only what a Drizzle-migrated vault hadn't run yet", async () => {
    const db = drizzleMigrated(VAULT_MIGRATIONS - 1);
    expect(await run(db, migrateVault)).toEqual([
      [VAULT_MIGRATIONS, VAULT_MIGRATION_FILES.at(-1)?.[0]],
    ]);
    expect(await run(db, appliedVaultMigrations)).toBe(VAULT_MIGRATIONS);
  });

  test("a failed migration leaves nothing behind", async () => {
    const db = drizzleMigrated(VAULT_MIGRATIONS - 1);
    // The last migration adds `cards.opened_at`; with it already there, it fails.
    db.run("ALTER TABLE cards ADD COLUMN opened_at integer");
    await expect(run(db, migrateVault)).rejects.toThrow();
    expect(ledger(db).map((row) => row.migration_id)).toEqual(
      Array.from({ length: VAULT_MIGRATIONS - 1 }, (_, index) => index + 1)
    );
  });
});
