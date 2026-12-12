import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { dueVaultSweeps } from "../background/sweeps";
import { encodeDocument, type StoredDocument } from "../documents/codec";
import { codecFor, documentTable } from "../documents/tables";
import { fakeBucket } from "../test/bucket";
import { putVaultRows, wakeVault } from "../test/storage";
import { doc } from "../test/vaultScenario";
import {
  BACKUP_MAX_AGE_MS,
  BACKUP_TASK,
  backupKey,
  backupPrefix,
  backupStillCurrent,
  deleteBackups,
  parseLastBackup,
} from "./backup";
import type { UserVault } from "./userVault";

// A vault's backup taken, changed and restored over bun:sqlite, with an
// in-memory R2 bucket.

const OWNER = "teak_backup_owner";

const put = (db: Database, table: string, documents: StoredDocument[]) => {
  const spec = documentTable(table);
  if (!spec) {
    throw new Error(`not a copied table: ${table}`);
  }
  const rows = documents.map((document) => {
    const encoded = encodeDocument(codecFor(spec), document);
    if ("error" in encoded) {
      throw new Error(encoded.error);
    }
    return encoded.row;
  });
  putVaultRows(db, table, rows);
};

const titles = (db: Database) =>
  (
    db.query("SELECT content FROM cards ORDER BY content").all() as {
      content: string;
    }[]
  ).map((row) => row.content);

const searchHits = (db: Database, word: string) =>
  (
    db
      .query(
        "SELECT count(*) AS n FROM card_text_fts WHERE card_text_fts MATCH ?"
      )
      .get(word) as { n: number }
  ).n;

const meta = (db: Database, key: string, value: string) =>
  db.run("INSERT INTO vault_meta (key, value) VALUES (?, ?)", [key, value]);

const setUp = async () => {
  const db = new Database(":memory:");
  const { bucket, objects, state } = fakeBucket();
  const vault = await wakeVault(db, { VAULT_BACKUPS: bucket });
  const first = doc("cards", { content: "First" });
  const second = doc("cards", { content: "Second" });
  put(db, "cards", [first, second]);
  put(db, "cardTextContents", [
    doc("cardTextContents", {
      cardId: first._id,
      kind: "document",
      text: "lighthouse keeper",
    }),
  ]);
  put(db, "cardEmbeddings", [
    doc("cardEmbeddings", {
      cardId: first._id,
      hash: "h1",
      shard: 0,
    }),
  ]);
  return { bucket, db, first, objects, state, vault };
};

const backUp = async (vault: UserVault) => {
  const backup = await vault.backUp(OWNER);
  if (!backup) {
    throw new Error("no backup");
  }
  return backup;
};

describe("vault backups", () => {
  test("restore puts back every row the backup took, and its search", async () => {
    const { db, objects, vault } = await setUp();
    const backup = await backUp(vault);
    expect(backup.key.startsWith(backupPrefix(OWNER))).toBe(true);
    expect(backup.rows.cards).toBe(2);
    expect(objects.size).toBe(1);

    db.run("UPDATE cards SET content = 'Renamed' WHERE content = 'First'");
    db.run("DELETE FROM card_text_contents");
    put(db, "cards", [doc("cards", { content: "Third" })]);
    expect(titles(db)).toEqual(["Renamed", "Second", "Third"]);
    expect(searchHits(db, "lighthouse")).toBe(0);

    const restored = await vault.restoreFromBackup(OWNER, backup.key);
    if ("refused" in restored) {
      throw new Error(restored.refused);
    }
    expect(restored.rows.cards).toBe(2);
    expect(restored.skippedTables).toEqual([]);
    expect(restored.undo).toBeString();
    expect(titles(db)).toEqual(["First", "Second"]);
    expect(searchHits(db, "lighthouse")).toBe(1);
    expect(vault.checkSearchIndexes()).toBeNull();
  });

  test("a restore keeps the vault's live bookkeeping", async () => {
    const { db, vault } = await setUp();
    const backup = await backUp(vault);
    meta(db, "live_mark", "1");
    await vault.restoreFromBackup(OWNER, backup.key);
    expect(
      db.query("SELECT value FROM vault_meta WHERE key = 'live_mark'").get()
    ).toEqual({ value: "1" });
  });

  test("a restore embeds every card again and deletes the vectors it took away", async () => {
    const { db, first, vault } = await setUp();
    const backup = await backUp(vault);
    const later = doc("cards", { content: "Later" });
    put(db, "cards", [later]);
    put(db, "cardEmbeddings", [
      doc("cardEmbeddings", {
        cardId: later._id,
        hash: "h2",
        shard: 0,
      }),
    ]);

    const restored = await vault.restoreFromBackup(OWNER, backup.key);
    if ("refused" in restored) {
      throw new Error(restored.refused);
    }
    expect(restored.embeddings).toEqual({ reembed: 1, vectorsToDelete: 1 });
    const ledger = db
      .query(
        "SELECT card_id, hash, due_at, pending_vector_delete_at FROM card_embeddings ORDER BY card_id"
      )
      .all() as {
      card_id: string;
      due_at: number | null;
      hash: string | null;
      pending_vector_delete_at: number | null;
    }[];
    const restoredRow = ledger.find((row) => row.card_id === first._id);
    expect(restoredRow?.hash).toBeNull();
    expect(restoredRow?.due_at).toBeNumber();
    const orphan = ledger.find((row) => row.card_id === later._id);
    expect(orphan?.pending_vector_delete_at).toBeNumber();
  });

  test("the nightly task skips a vault with no cards, and fails without a bucket", async () => {
    const { bucket, objects } = fakeBucket();
    const vault = await wakeVault(new Database(":memory:"), {
      VAULT_BACKUPS: bucket,
    });
    expect(await vault.backUp(OWNER)).toBeNull();
    expect((await vault.backUp(OWNER, { always: true }))?.rows.cards).toBe(0);
    expect(objects.size).toBe(1);

    const unbound = await wakeVault(new Database(":memory:"));
    await expect(unbound.backUp(OWNER)).rejects.toThrow("No backup bucket");
  });

  test("refuses another account's backup, a newer one and one cut short", async () => {
    const { bucket, objects, vault } = await setUp();
    const { key } = await backUp(vault);
    expect(await vault.restoreFromBackup("teak_someone_else", key)).toEqual({
      refused: "That backup isn't this account's",
    });
    expect(await vault.restoreFromBackup(OWNER, `${key}.missing`)).toEqual({
      refused: "No such backup",
    });

    const whole = objects.get(key)?.bytes ?? new Uint8Array();
    const lines = new TextDecoder().decode(Bun.gunzipSync(whole)).split("\n");
    const header = JSON.parse(lines[0] ?? "{}") as { migrations: number };
    const newer = [
      JSON.stringify({ ...header, migrations: header.migrations + 1 }),
      ...lines.slice(1),
    ].join("\n");
    await bucket.put(key, Bun.gzipSync(new TextEncoder().encode(newer)));
    expect(await vault.restoreFromBackup(OWNER, key)).toEqual({
      refused:
        "The backup is from a newer vault than this one: deploy that version first",
    });

    const cut = lines.slice(0, -2).join("\n");
    await bucket.put(key, Bun.gzipSync(new TextEncoder().encode(cut)));
    expect(await vault.restoreFromBackup(OWNER, key)).toEqual({
      refused: "The backup was cut short",
    });
  });

  test("a deletion under way stops backups and restores", async () => {
    const { db, objects, vault } = await setUp();
    const { key } = await backUp(vault);
    meta(db, "account_deletion", String(Date.now()));
    expect(await vault.backUp(OWNER)).toBeNull();
    expect(objects.size).toBe(1);
    const refused = await vault.restoreFromBackup(OWNER, key);
    expect("refused" in refused && refused.refused).toContain("being deleted");
    expect(titles(db)).toEqual(["First", "Second"]);
  });

  test("a recovery that didn't apply says so, and one that did catches search up", async () => {
    const { db, vault } = await setUp();
    const before = vault.vectorLedger();
    expect(await vault.restoreToBookmark("a-bookmark")).toEqual({
      undo: "undo-bookmark",
    });
    // The fake storage restores nothing, so the restart left the mark.
    expect(await vault.reconcileAfterRecovery(before)).toEqual({
      applied: false,
    });
    // A restore that applied takes the mark with it.
    await vault.restoreToBookmark("a-bookmark");
    db.run("DELETE FROM vault_meta WHERE key = 'recovery_pending'");
    expect(await vault.reconcileAfterRecovery(before)).toEqual({
      applied: true,
      embeddings: { reembed: 1, vectorsToDelete: 0 },
    });
  });

  test("a restore takes a backup from before the counts were counted, leaving out the dropped tables", async () => {
    const { bucket, db, first, objects, vault } = await setUp();
    const folder = doc("folders", {
      createdAt: 1,
      kind: "manual",
      name: "Reading",
      nameKey: "reading",
      updatedAt: 1,
    });
    put(db, "folders", [folder]);
    put(db, "folderCards", [
      doc("folderCards", {
        addedAt: 1,
        cardCreatedAt: 1,
        cardId: first._id,
        cardSavedAt: 1,
        folderId: folder._id,
        type: "text",
      }),
    ]);
    const { key } = await backUp(vault);

    // Rewrite it as a vault before migration 0006 wrote it: the counts spread
    // over shards, and other tables since dropped.
    const lines = new TextDecoder()
      .decode(Bun.gunzipSync(objects.get(key)?.bytes ?? new Uint8Array()))
      .split("\n")
      .filter(Boolean);
    const end = JSON.parse(lines.pop() ?? "{}") as {
      rows: Record<string, number>;
    };
    const old = [
      {
        t: "folder_card_counts",
        c: ["id", "creation_time", "folder_id", "user_id", "shard", "count"],
      },
      ["k1", 1, folder._id, OWNER, 0, 5],
      ["k2", 1, folder._id, OWNER, 3, -2],
      {
        t: "user_card_usage",
        c: [
          "id",
          "creation_time",
          "user_id",
          "active_card_count",
          "is_saturated",
          "updated_at",
        ],
      },
      ["u1", 1, OWNER, 40, 0, 1],
      {
        t: "user_card_usage_shards",
        c: [
          "id",
          "creation_time",
          "user_id",
          "shard",
          "active_card_count",
          "updated_at",
        ],
      },
      ["s1", 1, OWNER, 0, 40, 1],
      { t: "vault_tasks", c: ["id", "run_at"] },
      ["t1", 1],
      { t: "user_preferences", c: ["id", "creation_time", "locale"] },
      ["p1", 1, "de"],
    ];
    const rows = {
      ...end.rows,
      folder_card_counts: 2,
      user_card_usage: 1,
      user_card_usage_shards: 1,
      vault_tasks: 1,
      user_preferences: 1,
    };
    const kept = lines;
    const rewritten = `${[
      ...kept,
      ...old.map((value) => JSON.stringify(value)),
      JSON.stringify({ end: true, rows }),
    ].join("\n")}\n`;
    await bucket.put(key, Bun.gzipSync(new TextEncoder().encode(rewritten)));
    meta(db, "locale", "fr");

    const restored = await vault.restoreFromBackup(OWNER, key);
    if ("refused" in restored) {
      throw new Error(restored.refused);
    }
    expect(restored.skippedTables.sort()).toEqual([
      "folder_card_counts",
      "user_card_usage",
      "user_card_usage_shards",
      "user_preferences",
      "vault_tasks",
    ]);
    // The language is the vault's own now, so the live one stays.
    expect(
      db.query("SELECT value FROM vault_meta WHERE key = 'locale'").get()
    ).toEqual({ value: "fr" });
    expect(db.query("SELECT folder_id FROM folder_cards").all()).toEqual([
      { folder_id: folder._id },
    ]);
  });

  test("two backups in the same millisecond get their own keys", () => {
    expect(backupKey(OWNER, 1)).not.toBe(backupKey(OWNER, 1));
    expect(backupKey(OWNER, 1) < backupKey(OWNER, 2)).toBe(true);
  });

  test("runs nightly at 01:00 UTC through the vault's sweep, retrying the bucket", async () => {
    expect(dueVaultSweeps(Date.UTC(2026, 11, 8, 1, 0))).toContain(BACKUP_TASK);
    expect(dueVaultSweeps(Date.UTC(2026, 11, 8, 2, 0))).not.toContain(
      BACKUP_TASK
    );
    const { bucket, db, objects, state, vault } = await setUp();

    state.failPuts = 1;
    expect(await vault.runSweeps(OWNER, [BACKUP_TASK])).toEqual({
      failed: [],
    });
    expect(state.puts).toBe(2);
    expect(objects.size).toBe(1);

    // Nothing changed: no second backup, and nothing to fail.
    state.failPuts = 3;
    expect(await vault.runSweeps(OWNER, [BACKUP_TASK])).toEqual({
      failed: [],
    });
    expect(state.puts).toBe(2);

    db.run("UPDATE cards SET content = 'Renamed' WHERE content = 'First'");
    expect(await vault.runSweeps(OWNER, [BACKUP_TASK])).toEqual({
      failed: [BACKUP_TASK],
    });
    expect(objects.size).toBe(1);
    expect(await deleteBackups(bucket, OWNER)).toBe(1);
  });

  test("a nightly backup skips a vault unchanged since one under a week old", async () => {
    const { db, objects, vault } = await setUp();
    await backUp(vault);
    expect(await vault.backUp(OWNER)).toBeNull();
    expect(objects.size).toBe(1);

    // Each kind of change makes the next night's backup.
    const changes = [
      () => put(db, "cards", [doc("cards", { content: "Third" })]),
      () => db.run("DELETE FROM card_text_contents"),
      () => db.run("UPDATE cards SET content = 'Fist' WHERE content = 'First'"),
      () => db.run("UPDATE cards SET updated_at = updated_at + 1"),
    ];
    for (const change of changes) {
      change();
      await backUp(vault);
      expect(await vault.backUp(OWNER)).toBeNull();
    }
    expect(objects.size).toBe(1 + changes.length);
    // Asked for, a backup is taken anyway; vault_meta isn't a change.
    meta(db, "locale", "de");
    expect(await vault.backUp(OWNER)).toBeNull();
    expect(await vault.backUp(OWNER, { always: true })).not.toBeNull();
  });

  test("an unchanged vault is still backed up once its last backup is a week old", () => {
    const last = { fingerprint: "f", takenAt: 0 };
    expect(backupStillCurrent(last, "f", BACKUP_MAX_AGE_MS - 1)).toBe(true);
    expect(backupStillCurrent(last, "f", BACKUP_MAX_AGE_MS)).toBe(false);
    expect(backupStillCurrent(last, "g", 1)).toBe(false);
    expect(backupStillCurrent(undefined, "f", 1)).toBe(false);
    expect(parseLastBackup(JSON.stringify(last))).toEqual(last);
    expect(parseLastBackup("not json")).toBeUndefined();
    expect(parseLastBackup(undefined)).toBeUndefined();
  });
});
