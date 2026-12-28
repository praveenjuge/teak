import { Database } from "bun:sqlite";
import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import {
  fakeState,
  migrationFiles,
  migrationStatements,
} from "../test/storage";
import {
  appliedVaultMigrations,
  migrateVault,
  VAULT_MIGRATION_FILES,
  VAULT_MIGRATIONS,
  VAULT_MIGRATIONS_TABLE,
} from "./vaultMigrations";
import { vaultSqlClient } from "./vaultStorage";

const run = <A, E>(
  db: Database,
  effect: Effect.Effect<A, E, SqlClient.SqlClient>
) =>
  effect.pipe(
    Effect.provideService(
      SqlClient.SqlClient,
      vaultSqlClient(
        fakeState(db).state.storage as unknown as DurableObjectStorage
      )
    )
  );

// A vault as Drizzle's migrator left it after its first `count` migrations.
const drizzleMigrated = (count: number) => {
  const db = new Database(":memory:");
  db.run(
    "CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, hash text NOT NULL, created_at numeric)"
  );
  for (const [at, { name, text }] of migrationFiles("vault")
    .slice(0, count)
    .entries()) {
    for (const statement of migrationStatements(text)) {
      db.run(statement);
    }
    db.run(
      "INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)",
      [name, at]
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
  it.live("migrate an empty vault, once", () =>
    Effect.gen(function* () {
      const db = new Database(":memory:");
      const ran = yield* run(db, migrateVault);
      expect(ran).toHaveLength(VAULT_MIGRATIONS);
      expect(yield* run(db, migrateVault)).toEqual([]);
      expect(yield* run(db, appliedVaultMigrations)).toBe(VAULT_MIGRATIONS);
      expect(
        db
          .query(
            "SELECT count(*) AS n FROM pragma_table_info('cards') WHERE name IN ('gone_at', 'revisited_at')"
          )
          .get()
      ).toEqual({ n: 2 });
    })
  );

  it.live(
    "adopt a Drizzle-migrated vault's ledger without running anything again",
    () =>
      Effect.gen(function* () {
        const db = drizzleMigrated(VAULT_MIGRATIONS);
        expect(yield* run(db, migrateVault)).toEqual([]);
        expect(ledger(db)).toEqual(
          VAULT_MIGRATION_FILES.map(([name], index) => ({
            migration_id: index + 1,
            name,
          }))
        );
      })
  );

  it.live("run only what a Drizzle-migrated vault hadn't run yet", () =>
    Effect.gen(function* () {
      const db = drizzleMigrated(VAULT_MIGRATIONS - 1);
      expect(yield* run(db, migrateVault)).toEqual([
        [VAULT_MIGRATIONS, VAULT_MIGRATION_FILES.at(-1)?.[0]],
      ]);
      expect(yield* run(db, appliedVaultMigrations)).toBe(VAULT_MIGRATIONS);
    })
  );

  it.live("a failed migration leaves nothing behind", () =>
    Effect.gen(function* () {
      const db = drizzleMigrated(VAULT_MIGRATIONS - 1);
      db.run("ALTER TABLE cards ADD COLUMN revisited_at integer");
      yield* Effect.promise(() =>
        expect(Effect.runPromise(run(db, migrateVault))).rejects.toThrow()
      );
      expect(ledger(db).map((row) => row.migration_id)).toEqual(
        Array.from({ length: VAULT_MIGRATIONS - 1 }, (_, index) => index + 1)
      );
    })
  );
});
