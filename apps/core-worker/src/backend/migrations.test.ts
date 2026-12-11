import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildCardSearchText,
  highlightSearchText,
} from "@teak/shared/search/searchText";
import {
  type DrizzleSQLiteSnapshotJSON,
  generateSQLiteDrizzleJson,
  generateSQLiteMigration,
} from "drizzle-kit/api";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { getTableConfig, SQLiteTable } from "drizzle-orm/sqlite-core";
import * as globalSchema from "./global/schema";
import * as vaultSchema from "./vault/schema";
import { SEARCH_INDEXES } from "./vault/userVault";
import { VAULT_MIGRATION_FILES } from "./vault/vaultMigrations";

const MIGRATIONS = join(import.meta.dir, "../../migrations");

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

const schemaTables = (schema: Record<string, unknown>) =>
  Object.values(schema)
    .filter((table): table is SQLiteTable => table instanceof SQLiteTable)
    .map((table) => getTableConfig(table).name);

// An external-content FTS5 index is a virtual table and four shadow tables.
const ftsTables = (index: string) =>
  ["", "_config", "_data", "_docsize", "_idx"].map(
    (suffix) => `${index}${suffix}`
  );

describe.each([
  ["global", globalSchema, []],
  ["vault", vaultSchema, SEARCH_INDEXES.flatMap(ftsTables)],
] as const)("%s migrations", (folder, schema, virtualTables) => {
  test("apply in order to an empty database", () => {
    expect(tables(migrated(folder))).toEqual(
      [...schemaTables(schema), ...virtualTables].sort()
    );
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

test("the vault's Migrator holds every migration file, in order", () => {
  const tags = journal("vault").entries.map((entry) => entry.tag);
  expect(VAULT_MIGRATION_FILES).toHaveLength(tags.length);
  for (const [i, tag] of tags.entries()) {
    expect(VAULT_MIGRATION_FILES[i]).toEqual([
      tag.replace(/^\d+_/, ""),
      readFileSync(join(MIGRATIONS, "vault", `${tag}.sql`), "utf8"),
    ]);
  }
});

describe("vault keyword search", () => {
  const searchDocument = (id: string, searchableText: string) => [
    id,
    1,
    `card_${id}`,
    searchableText,
    "link",
    1,
    1,
    1,
    1,
  ];
  const insert = (db: Database, id: string, text: string) =>
    db.run(
      `INSERT INTO card_search_documents (id, creation_time, card_id, searchable_text, type, source_updated_at, card_created_at, card_saved_at, card_creation_time) VALUES (${new Array(9).fill("?").join(", ")})`,
      searchDocument(id, text)
    );
  const matches = (db: Database, query: string) =>
    (
      db
        .query(
          "SELECT d.id FROM card_search_fts f JOIN card_search_documents d ON d.seq = f.rowid WHERE card_search_fts MATCH ? ORDER BY d.id"
        )
        .all(query) as { id: string }[]
    ).map((row) => row.id);

  test("finds a card by its text, accents and word starts included", () => {
    const db = migrated("vault");
    insert(db, "a", "Crème brûlée recipe");
    insert(db, "b", "Sourdough starter");
    expect(matches(db, "creme")).toEqual(["a"]);
    expect(matches(db, "sour*")).toEqual(["b"]);
  });

  test("follows every update and delete of its table", () => {
    const db = migrated("vault");
    insert(db, "a", "first words");
    db.run(
      "UPDATE card_search_documents SET searchable_text = 'second words' WHERE id = 'a'"
    );
    expect(matches(db, "first")).toEqual([]);
    expect(matches(db, "second")).toEqual(["a"]);
    db.run("DELETE FROM card_search_documents WHERE id = 'a'");
    expect(matches(db, "words")).toEqual([]);
    for (const index of SEARCH_INDEXES) {
      db.run(
        `INSERT INTO ${index}(${index}, rank) VALUES ('integrity-check', 1)`
      );
    }
  });

  test("finds document text through the text index", () => {
    const db = migrated("vault");
    db.run(
      "INSERT INTO card_text_contents (id, creation_time, card_id, kind, text, char_count, truncated) VALUES ('t', 1, 'card_t', 'document', 'quarterly revenue table', 23, 0)"
    );
    const found = db
      .query(
        "SELECT c.card_id FROM card_text_fts f JOIN card_text_contents c ON c.seq = f.rowid WHERE card_text_fts MATCH 'revenue'"
      )
      .all();
    expect(found).toEqual([{ card_id: "card_t" }]);
  });
});

test("the D1 rebuild of api_idempotency_keys keeps phase 8's rows", () => {
  const sqlite = new Database(":memory:");
  const run = (tag: string) => {
    for (const statement of readFileSync(
      join(MIGRATIONS, "global", `${tag}.sql`),
      "utf8"
    ).split("--> statement-breakpoint")) {
      sqlite.run(statement);
    }
  };
  const [first, second] = journal("global").entries.map((entry) => entry.tag);
  run(first ?? "");
  sqlite.run(
    "INSERT INTO api_idempotency_keys (id, user_id, key_hash, method, path, request_hash, state, response_status, response_body, expires_at, created_at, updated_at) VALUES ('k', 'u', 'h', 'POST', '/v1/cards', 'r', 'pending', 0, NULL, 3, 1, 2)"
  );
  run(second ?? "");
  expect(
    sqlite
      .query(
        "SELECT id, creation_time, response_body, created_at FROM api_idempotency_keys"
      )
      .all()
  ).toEqual([
    { id: "k", creation_time: 1, response_body: "null", created_at: 1 },
  ]);
});

// A vault's statements in migration `index`, from the SQL file itself.
const vaultStatements = (index: number) =>
  readFileSync(
    join(MIGRATIONS, "vault", `${journal("vault").entries[index]?.tag}.sql`),
    "utf8"
  ).split("--> statement-breakpoint");

// The vault as it stood before migration `index`.
const vaultBefore = (index: number) => {
  const db = new Database(":memory:");
  for (let at = 0; at < index; at += 1) {
    for (const statement of vaultStatements(at)) {
      db.run(statement);
    }
  }
  return db;
};

const runVaultMigration = (db: Database, index: number) => {
  for (const statement of vaultStatements(index)) {
    db.run(statement);
  }
};

// A row with `values`, and a zero or empty string in each other NOT NULL
// column.
const insertRow = (
  db: Database,
  table: string,
  values: Record<string, string | number | null>
) => {
  const columns = db.query(`PRAGMA table_info(${table})`).all() as {
    name: string;
    notnull: number;
    type: string;
  }[];
  const row: Record<string, string | number | null> = {};
  for (const column of columns) {
    if (column.name in values) {
      row[column.name] = values[column.name] ?? null;
    } else if (column.notnull === 1) {
      row[column.name] = column.type === "text" ? "" : 0;
    }
  }
  const names = Object.keys(row);
  db.run(
    `INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
    Object.values(row)
  );
};

describe("vault migration 0006", () => {
  test("leaves one count row per folder and one usage row, counted again", () => {
    const db = vaultBefore(6);
    for (const [id, flags] of [
      ["c1", {}],
      ["c2", { is_archived: 1 }],
      ["c3", { is_deleted: 1 }],
      ["c4", {}],
    ] as const) {
      insertRow(db, "cards", { id, ...flags });
    }
    for (const [id, folder, flags] of [
      ["fc1", "f1", {}],
      ["fc2", "f1", { is_archived: 1 }],
      ["fc3", "f1", { is_deleted: 1 }],
      ["fc4", "f1", {}],
      ["fc5", "f2", {}],
    ] as const) {
      insertRow(db, "folder_cards", { id, folder_id: folder, ...flags });
    }
    // Shards that drifted: f1 sums to 7, f2 to -1, f3 has no cards.
    for (const [id, folder, shard, count] of [
      ["k1", "f1", 0, 4],
      ["k2", "f1", 1, 3],
      ["k3", "f2", 0, 0],
      ["k4", "f2", 5, -1],
      ["k5", "f3", 0, 2],
    ] as const) {
      insertRow(db, "folder_card_counts", {
        id,
        folder_id: folder,
        shard,
        count,
      });
    }
    insertRow(db, "user_card_usage", { id: "u1", active_card_count: 9 });
    insertRow(db, "user_card_usage", { id: "u2", active_card_count: 1 });
    insertRow(db, "user_card_usage_shards", { id: "s1", active_card_count: 5 });

    runVaultMigration(db, 6);

    expect(
      db
        .query(
          "SELECT folder_id, count FROM folder_card_counts ORDER BY folder_id"
        )
        .all()
    ).toEqual([
      { folder_id: "f1", count: 2 },
      { folder_id: "f2", count: 1 },
      { folder_id: "f3", count: 0 },
    ]);
    expect(
      db.query("SELECT id, active_card_count FROM user_card_usage").all()
    ).toEqual([{ id: "u1", active_card_count: 3 }]);
    expect(tables(db)).not.toContain("user_card_usage_shards");
  });
});

describe("vault migration 0007", () => {
  test("moves a setup still under way to vault_meta and drops the count tables", () => {
    const db = vaultBefore(7);
    insertRow(db, "vault_meta", { key: "created_at", value: "1" });
    insertRow(db, "vault_setups", { id: "s2", started_at: 2000 });
    insertRow(db, "vault_setups", { id: "s1", started_at: 1500 });

    runVaultMigration(db, 7);

    expect(
      db.query("SELECT key, value FROM vault_meta ORDER BY key").all()
    ).toEqual([
      { key: "created_at", value: "1" },
      { key: "setup_started_at", value: "1500" },
    ]);
    for (const table of [
      "folder_card_counts",
      "user_card_usage",
      "vault_setups",
    ]) {
      expect(tables(db)).not.toContain(table);
    }
  });

  test("adds no setup key to a vault whose setup finished", () => {
    const db = vaultBefore(7);
    runVaultMigration(db, 7);
    expect(db.query("SELECT key FROM vault_meta").all()).toEqual([]);
  });
});

describe("vault migration 0008", () => {
  test("keeps the summary's time and only the tag rows of the cards as they are", () => {
    const db = vaultBefore(8);
    insertRow(db, "cards", { id: "c1" });
    insertRow(db, "cards", { id: "c2" });
    insertRow(db, "user_tag_summaries", { id: "s", computed_at: 1234 });
    insertRow(db, "card_search_tag_sync_states", {
      id: "st1",
      card_id: "c1",
      phase: "complete",
      tag_generation: 3,
    });
    for (const [id, card, tag, generation] of [
      ["t1", "c1", "kept", 3],
      ["t2", "c1", "stale", 2],
      ["t3", "c2", "twice", 1],
      ["t4", "c2", "twice", 1],
      ["t5", "gone", "orphan", 1],
    ] as const) {
      insertRow(db, "card_search_tags", {
        id,
        card_id: card,
        tag,
        sync_generation: generation,
      });
    }

    runVaultMigration(db, 8);

    expect(db.query("SELECT key, value FROM vault_meta").all()).toEqual([
      { key: "tags_changed_at", value: "1234" },
    ]);
    expect(
      db
        .query("SELECT id, card_id, tag FROM card_search_tags ORDER BY id")
        .all()
    ).toEqual([
      { id: "t1", card_id: "c1", tag: "kept" },
      { id: "t3", card_id: "c2", tag: "twice" },
    ]);
    for (const table of [
      "card_search_tag_sync_states",
      "tag_count_deltas",
      "tag_summary_refreshes",
      "user_tag_counts",
      "user_tag_summaries",
    ]) {
      expect(tables(db)).not.toContain(table);
    }
  });
});

describe("vault migration 0009", () => {
  test("drops every vault table's owner column and keeps its rows and search", () => {
    const db = vaultBefore(9);
    insertRow(db, "cards", { id: "c1", user_id: "teak_owner", content: "x" });
    insertRow(db, "card_search_documents", {
      id: "d1",
      card_id: "c1",
      user_id: "teak_owner",
      searchable_text: "sourdough starter",
    });
    const owned = (
      db
        .query(
          "SELECT m.name FROM sqlite_master m WHERE m.type = 'table' AND EXISTS (SELECT 1 FROM pragma_table_info(m.name) p WHERE p.name = 'user_id')"
        )
        .all() as { name: string }[]
    ).map((row) => row.name);
    expect(owned.length).toBeGreaterThan(20);

    runVaultMigration(db, 9);

    for (const table of owned) {
      expect(
        (db.query(`PRAGMA table_info(${table})`).all() as { name: string }[])
          .map((column) => column.name)
          .includes("user_id")
      ).toBe(false);
    }
    expect(db.query("SELECT id, content FROM cards").all()).toEqual([
      { id: "c1", content: "x" },
    ]);
    expect(
      db
        .query(
          "SELECT d.id FROM card_search_fts f JOIN card_search_documents d ON d.seq = f.rowid WHERE card_search_fts MATCH 'sourdough'"
        )
        .all()
    ).toEqual([{ id: "d1" }]);
  });
});

describe("vault migration 0010", () => {
  test("moves the newest chosen language to vault_meta", () => {
    const db = vaultBefore(10);
    insertRow(db, "user_preferences", {
      id: "p1",
      locale: "fr",
      updated_at: 1,
    });
    insertRow(db, "user_preferences", {
      id: "p2",
      locale: "de",
      updated_at: 2,
    });

    runVaultMigration(db, 10);

    expect(
      db.query("SELECT value FROM vault_meta WHERE key = 'locale'").all()
    ).toEqual([{ value: "de" }]);
    expect(tables(db)).not.toContain("user_preferences");
  });

  test("adds no language to a vault that never chose one", () => {
    const db = vaultBefore(10);
    runVaultMigration(db, 10);
    expect(db.query("SELECT key FROM vault_meta").all()).toEqual([]);
  });
});

describe("vault migration 0011", () => {
  test("moves an import's upload into a session and fails one never started", () => {
    const db = vaultBefore(11);
    const parts = JSON.stringify([{ partNumber: 1, etag: "a", size: 64 }]);
    insertRow(db, "import_jobs", {
      id: "uploading",
      status: "uploading",
      file_name: "pocket.csv",
      file_size: 100,
      source_key: "src/uploading",
      upload_id: "u1",
      upload_expires_at: 5000,
      uploaded_parts: parts,
      created_at: 1000,
    });
    insertRow(db, "import_jobs", {
      id: "unstarted",
      status: "uploading",
      updated_at: 1200,
    });
    insertRow(db, "import_jobs", { id: "done", status: "completed" });

    runVaultMigration(db, 11);

    expect(
      db
        .query(
          "SELECT id, import_job_id, source_key, upload_id, file_name, file_size, part_size, parts, status, expires_at FROM file_upload_sessions"
        )
        .all()
    ).toEqual([
      {
        id: "uploading",
        import_job_id: "uploading",
        source_key: "src/uploading",
        upload_id: "u1",
        file_name: "pocket.csv",
        file_size: 100,
        part_size: 64 * 1024 * 1024,
        parts,
        status: "uploading",
        expires_at: 5000,
      },
    ]);
    expect(
      db
        .query(
          "SELECT id, status, failure_class, completed_at FROM import_jobs ORDER BY id"
        )
        .all()
    ).toEqual([
      {
        id: "done",
        status: "completed",
        failure_class: null,
        completed_at: null,
      },
      {
        id: "unstarted",
        status: "failed",
        failure_class: "upload_setup_failed",
        completed_at: 1200,
      },
      {
        id: "uploading",
        status: "uploading",
        failure_class: null,
        completed_at: null,
      },
    ]);
  });
});

describe("vault migration 0012", () => {
  test("adds each card's highlights to its search text, as the change hook writes it", () => {
    const db = vaultBefore(12);
    for (const [seq, id, text] of [
      [1, "d1", "Gardens"],
      [2, "d2", ""],
      [3, "d3", "Untouched"],
    ] as const) {
      insertRow(db, "card_search_documents", {
        seq,
        id,
        card_id: id.replace("d", "c"),
        searchable_text: text,
      });
    }
    for (const [id, card, quote, note, createdAt] of [
      ["h2", "c1", "Water in the morning", "  ", 2],
      ["h1", "c1", "Mulch keeps the soil cool", "try compost", 1],
      ["h3", "c2", "Plant marigolds", null, 1],
    ] as const) {
      insertRow(db, "highlights", {
        id,
        card_id: card,
        quote,
        note,
        created_at: createdAt,
        source: "reader",
      });
    }

    runVaultMigration(db, 12);

    expect(
      db
        .query(
          "SELECT id, searchable_text FROM card_search_documents ORDER BY id"
        )
        .all()
    ).toEqual([
      {
        id: "d1",
        searchable_text: buildCardSearchText(
          { content: "Gardens" },
          undefined,
          undefined,
          highlightSearchText([
            { quote: "Mulch keeps the soil cool", note: "try compost" },
            { quote: "Water in the morning", note: "  " },
          ])
        ),
      },
      { id: "d2", searchable_text: "Plant marigolds" },
      { id: "d3", searchable_text: "Untouched" },
    ]);
    expect(
      db
        .query(
          "SELECT d.id FROM card_search_fts f JOIN card_search_documents d ON d.seq = f.rowid WHERE card_search_fts MATCH 'compost'"
        )
        .all()
    ).toEqual([{ id: "d1" }]);
    expect(
      db
        .query(
          "SELECT count(*) AS n FROM pragma_table_info('cards') WHERE name = 'opened_at'"
        )
        .get()
    ).toEqual({ n: 1 });
  });
});
