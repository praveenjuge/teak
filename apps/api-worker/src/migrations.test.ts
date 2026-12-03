import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type DrizzleSQLiteSnapshotJSON,
  generateSQLiteDrizzleJson,
  generateSQLiteMigration,
} from "drizzle-kit/api";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import * as globalSchema from "./global/schema";
import * as vaultSchema from "./vault/schema";

const MIGRATIONS = join(import.meta.dir, "../migrations");

const journal = (folder: string) =>
  JSON.parse(
    readFileSync(join(MIGRATIONS, folder, "meta/_journal.json"), "utf8")
  ) as { entries: { idx: number; tag: string }[] };

const latestSnapshot = (folder: string) => {
  const last = journal(folder).entries.at(-1);
  const name = `${String(last?.idx ?? 0).padStart(4, "0")}_snapshot.json`;
  return JSON.parse(
    readFileSync(join(MIGRATIONS, folder, "meta", name), "utf8")
  ) as DrizzleSQLiteSnapshotJSON;
};

const tables = (db: Database) =>
  db
    .query(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '__drizzle%' ORDER BY name"
    )
    .all()
    .map((row) => (row as { name: string }).name);

describe.each([
  ["global", globalSchema, ["api_idempotency_keys"]],
  ["vault", vaultSchema, ["vault_meta"]],
] as const)("%s migrations", (folder, schema, expected) => {
  test("apply in order to an empty database", () => {
    const sqlite = new Database(":memory:");
    migrate(drizzle(sqlite), {
      migrationsFolder: join(MIGRATIONS, folder),
    });
    expect(tables(sqlite)).toEqual([...expected]);
  });

  test("hold every change to the schema (run `bun run db:generate`)", async () => {
    const current = await generateSQLiteDrizzleJson(schema);
    const pending = await generateSQLiteMigration(
      latestSnapshot(folder),
      current
    );
    expect(pending).toEqual([]);
  });
});
