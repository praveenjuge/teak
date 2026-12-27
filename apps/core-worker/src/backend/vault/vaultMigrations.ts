import { SqliteMigrator } from "@effect/sql-sqlite-do";
import { Array as Arr, Effect } from "effect";
import { type Migrator, SqlClient } from "effect/sql";
import m0000 from "../../../migrations/vault/0000_vault_meta.sql";
import m0001 from "../../../migrations/vault/0001_convex_vault_tables.sql";
import m0002 from "../../../migrations/vault/0002_card_search_fts.sql";
import m0003 from "../../../migrations/vault/0003_outbox_and_rate_limits.sql";
import m0004 from "../../../migrations/vault/0004_vault_tasks.sql";
import m0005 from "../../../migrations/vault/0005_drop_vault_tasks.sql";
import m0006 from "../../../migrations/vault/0006_one_count_row.sql";
import m0007 from "../../../migrations/vault/0007_counts_and_setup_from_rows.sql";
import m0008 from "../../../migrations/vault/0008_tags_counted_from_rows.sql";
import m0009 from "../../../migrations/vault/0009_vault_rows_without_owner.sql";
import m0010 from "../../../migrations/vault/0010_locale_in_vault_meta.sql";
import m0011 from "../../../migrations/vault/0011_imports_upload_through_sessions.sql";
import m0012 from "../../../migrations/vault/0012_card_opened_at.sql";
import m0013 from "../../../migrations/vault/0013_pending_file_cards.sql";
import m0014 from "../../../migrations/vault/0014_links_gone_from_the_web.sql";
import m0015 from "../../../migrations/vault/0015_card_revisited_at.sql";

// The vault's schema, migrated by Effect's Migrator (`effect_sql_migrations`).
// Each migration is a SQL file in migrations/vault, written by hand; add the
// next one at the end of `VAULT_MIGRATION_FILES` with the next number.
// Statements in a file are split at `--> statement-breakpoint`.
//
// Vaults Drizzle migrated keep their ledger in `__drizzle_migrations`: the
// first wake under Effect copies it over (`adoptDrizzleLedger`), since Drizzle
// applied its migrations in order, so its count names the ones done.

export const VAULT_MIGRATION_FILES: readonly (readonly [
  name: string,
  sql: string,
])[] = [
  ["vault_meta", m0000],
  ["convex_vault_tables", m0001],
  ["card_search_fts", m0002],
  ["outbox_and_rate_limits", m0003],
  ["vault_tasks", m0004],
  ["drop_vault_tasks", m0005],
  ["one_count_row", m0006],
  ["counts_and_setup_from_rows", m0007],
  ["tags_counted_from_rows", m0008],
  ["vault_rows_without_owner", m0009],
  ["locale_in_vault_meta", m0010],
  ["imports_upload_through_sessions", m0011],
  ["card_opened_at", m0012],
  ["pending_file_cards", m0013],
  ["links_gone_from_the_web", m0014],
  ["card_revisited_at", m0015],
];

export const VAULT_MIGRATIONS = VAULT_MIGRATION_FILES.length;

export const VAULT_MIGRATIONS_TABLE = "effect_sql_migrations";

/** Drizzle's ledger, which older vaults still have. */
const DRIZZLE_LEDGER = "__drizzle_migrations";

const statementsOf = (text: string) =>
  text
    .split("--> statement-breakpoint")
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0);

const runFile = (text: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    for (const statement of statementsOf(text)) {
      yield* sql.unsafe(statement);
    }
  });

const loader: Migrator.Loader = Effect.succeed(
  VAULT_MIGRATION_FILES.map(
    ([name, text], index) =>
      [index + 1, name, Effect.succeed(runFile(text))] as const
  )
);

const tableExists = (sql: SqlClient.SqlClient, name: string) =>
  Effect.map(
    sql<{
      found: number;
    }>`SELECT count(*) AS found FROM sqlite_master WHERE type = 'table' AND name = ${name}`,
    ([row]) => (row?.found ?? 0) > 0
  );

/**
 * Copies Drizzle's ledger into the Migrator's, once: a vault Drizzle
 * migrated `n` times has run the first `n` files.
 */
const adoptDrizzleLedger = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  if (
    (yield* tableExists(sql, VAULT_MIGRATIONS_TABLE)) ||
    !(yield* tableExists(sql, DRIZZLE_LEDGER))
  ) {
    return;
  }
  const [row] = yield* sql<{
    applied: number;
  }>`SELECT count(*) AS applied FROM ${sql(DRIZZLE_LEDGER)}`;
  const applied = Math.min(row?.applied ?? 0, VAULT_MIGRATIONS);
  yield* sql`CREATE TABLE ${sql(VAULT_MIGRATIONS_TABLE)} (
  migration_id integer PRIMARY KEY NOT NULL,
  created_at datetime NOT NULL DEFAULT current_timestamp,
  name VARCHAR(255) NOT NULL
)`;
  const done = VAULT_MIGRATION_FILES.slice(0, applied).map(([name], index) => ({
    migration_id: index + 1,
    name,
  }));
  if (Arr.isArrayNonEmpty(done)) {
    yield* sql`INSERT INTO ${sql(VAULT_MIGRATIONS_TABLE)} ${sql.insert(done)}`;
  }
});

export const migrateVault = adoptDrizzleLedger.pipe(
  Effect.andThen(SqliteMigrator.run({ loader, table: VAULT_MIGRATIONS_TABLE })),
  Effect.withSpan("vault.migrate")
);

export const appliedVaultMigrations = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  if (!(yield* tableExists(sql, VAULT_MIGRATIONS_TABLE))) {
    return 0;
  }
  const [row] = yield* sql<{
    applied: number;
  }>`SELECT count(*) AS applied FROM ${sql(VAULT_MIGRATIONS_TABLE)}`;
  return row?.applied ?? 0;
});
