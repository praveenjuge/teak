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
import { getTableConfig, SQLiteTable } from "drizzle-orm/sqlite-core";
import vaultBundle from "../migrations/vault/migrations.js";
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

const migrated = (folder: string) => {
  const sqlite = new Database(":memory:");
  migrate(drizzle(sqlite), { migrationsFolder: join(MIGRATIONS, folder) });
  return sqlite;
};

// What a table looks like: each column's name, NOT NULL and key, and each
// index's name, uniqueness and columns.
const shapeOf = (db: Database, table: string) => ({
  columns: (
    db.query(`PRAGMA table_info(${table})`).all() as {
      name: string;
      notnull: number;
      pk: number;
    }[]
  )
    .map(({ name, notnull, pk }) => ({
      name,
      notNull: notnull === 1,
      pk: pk > 0,
    }))
    .sort((a, b) => a.name.localeCompare(b.name)),
  indexes: (
    db.query(`PRAGMA index_list(${table})`).all() as {
      name: string;
      origin: string;
      unique: number;
    }[]
  )
    .filter((index) => index.origin === "c")
    .map(({ name, unique }) => ({
      name,
      unique: unique === 1,
      columns: (
        db.query(`PRAGMA index_info(${name})`).all() as { name: string }[]
      ).map((column) => column.name),
    }))
    .sort((a, b) => a.name.localeCompare(b.name)),
});

// The same shape, as the Drizzle schema declares it.
const declaredShape = (table: SQLiteTable) => {
  const config = getTableConfig(table);
  return {
    columns: config.columns
      .map((column) => ({
        name: column.name,
        notNull: column.notNull,
        pk: column.primary,
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    indexes: config.indexes
      .map((index) => ({
        name: index.config.name,
        unique: index.config.unique,
        columns: index.config.columns.map(
          (column) => (column as { name: string }).name
        ),
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
};

describe.each([
  ["global", globalSchema, ["api_idempotency_keys"]],
  ["vault", vaultSchema, ["vault_meta"]],
] as const)("%s migrations", (folder, schema, expected) => {
  test("apply in order to an empty database", () => {
    expect(tables(migrated(folder))).toEqual([...expected]);
  });

  test("build each table as the schema declares it", () => {
    const sqlite = migrated(folder);
    for (const table of Object.values(schema)) {
      if (table instanceof SQLiteTable) {
        expect(shapeOf(sqlite, getTableConfig(table).name)).toEqual(
          declaredShape(table)
        );
      }
    }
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

test("the vault's bundle holds every migration in its journal", () => {
  const tags = journal("vault").entries.map((entry) => entry.tag);
  const bundled = Object.values(vaultBundle.migrations);
  expect(bundled).toHaveLength(tags.length);
  for (const [i, tag] of tags.entries()) {
    expect(bundled[i]).toBe(
      readFileSync(join(MIGRATIONS, "vault", `${tag}.sql`), "utf8")
    );
  }
});
