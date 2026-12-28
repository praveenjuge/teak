import { Database } from "bun:sqlite";
import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { failureText } from "../../test/effects";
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

const setUp = Effect.fnUntraced(function* () {
  const db = new Database(":memory:");
  const { bucket, objects, state } = fakeBucket();
  const vault = yield* wakeVault(db, { VAULT_BACKUPS: bucket });
  const first = doc("cards", { content: "First" });
  const second = doc("cards", { content: "Second" });
  put(db, "cards", [first, second]);
  put(db, "cardTextContents", [
    doc("cardTextContents", {
      cardId: first.id,
      kind: "document",
      text: "lighthouse keeper",
    }),
  ]);
  put(db, "cardEmbeddings", [
    doc("cardEmbeddings", {
      cardId: first.id,
      hash: "h1",
      shard: 0,
    }),
  ]);
  return { bucket, db, first, objects, state, vault };
});

const backUp = Effect.fnUntraced(function* (vault: UserVault) {
  const backup = yield* Effect.promise(() => vault.backUp(OWNER));
  if (!backup) {
    throw new Error("no backup");
  }
  return backup;
});

describe("vault backups", () => {
  it.live("restore puts back every row the backup took, and its search", () =>
    Effect.gen(function* () {
      const { db, objects, vault } = yield* setUp();
      const backup = yield* backUp(vault);
      expect(backup.key.startsWith(backupPrefix(OWNER))).toBe(true);
      expect(backup.rows.cards).toBe(2);
      expect(objects.size).toBe(1);

      db.run("UPDATE cards SET content = 'Renamed' WHERE content = 'First'");
      db.run("DELETE FROM card_text_contents");
      put(db, "cards", [doc("cards", { content: "Third" })]);
      expect(titles(db)).toEqual(["Renamed", "Second", "Third"]);
      expect(searchHits(db, "lighthouse")).toBe(0);

      const restored = yield* Effect.promise(() =>
        vault.restoreFromBackup(OWNER, backup.key)
      );
      if ("refused" in restored) {
        throw new Error(restored.refused);
      }
      expect(restored.rows.cards).toBe(2);
      expect(restored.skippedTables).toEqual([]);
      expect(restored.undo).toBeString();
      expect(titles(db)).toEqual(["First", "Second"]);
      expect(searchHits(db, "lighthouse")).toBe(1);
      expect(vault.checkSearchIndexes()).toBeNull();
    })
  );

  it.live("a restore keeps the vault's live bookkeeping", () =>
    Effect.gen(function* () {
      const { db, vault } = yield* setUp();
      const backup = yield* backUp(vault);
      meta(db, "live_mark", "1");
      yield* Effect.promise(() => vault.restoreFromBackup(OWNER, backup.key));
      expect(
        db.query("SELECT value FROM vault_meta WHERE key = 'live_mark'").get()
      ).toEqual({ value: "1" });
    })
  );

  it.live(
    "a restore embeds every card again and deletes the vectors it took away",
    () =>
      Effect.gen(function* () {
        const { db, first, vault } = yield* setUp();
        const backup = yield* backUp(vault);
        const later = doc("cards", { content: "Later" });
        put(db, "cards", [later]);
        put(db, "cardEmbeddings", [
          doc("cardEmbeddings", {
            cardId: later.id,
            hash: "h2",
            shard: 0,
          }),
        ]);

        const restored = yield* Effect.promise(() =>
          vault.restoreFromBackup(OWNER, backup.key)
        );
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
        const restoredRow = ledger.find((row) => row.card_id === first.id);
        expect(restoredRow?.hash).toBeNull();
        expect(restoredRow?.due_at).toBeNumber();
        const orphan = ledger.find((row) => row.card_id === later.id);
        expect(orphan?.pending_vector_delete_at).toBeNumber();
      })
  );

  it.live(
    "the nightly task skips a vault with no cards, and fails without a bucket",
    () =>
      Effect.gen(function* () {
        const { bucket, objects } = fakeBucket();
        const vault = yield* wakeVault(new Database(":memory:"), {
          VAULT_BACKUPS: bucket,
        });
        expect(yield* Effect.promise(() => vault.backUp(OWNER))).toBeNull();
        expect(
          (yield* Effect.promise(() => vault.backUp(OWNER, { always: true })))
            ?.rows.cards
        ).toBe(0);
        expect(objects.size).toBe(1);

        const unbound = yield* wakeVault(new Database(":memory:"));
        expect(
          yield* failureText(Effect.promise(() => unbound.backUp(OWNER)))
        ).toContain("No backup bucket");
      })
  );

  it.live(
    "refuses another account's backup, a newer one and one cut short",
    () =>
      Effect.gen(function* () {
        const { bucket, objects, vault } = yield* setUp();
        const { key } = yield* backUp(vault);
        expect(
          yield* Effect.promise(() =>
            vault.restoreFromBackup("teak_someone_else", key)
          )
        ).toEqual({
          refused: "That backup isn't this account's",
        });
        expect(
          yield* Effect.promise(() =>
            vault.restoreFromBackup(OWNER, `${key}.missing`)
          )
        ).toEqual({
          refused: "No such backup",
        });

        const whole = objects.get(key)?.bytes ?? new Uint8Array();
        const lines = new TextDecoder()
          .decode(Bun.gunzipSync(whole))
          .split("\n");
        const header = JSON.parse(lines[0] ?? "{}") as { migrations: number };
        const newer = [
          JSON.stringify({ ...header, migrations: header.migrations + 1 }),
          ...lines.slice(1),
        ].join("\n");
        yield* Effect.promise(() =>
          bucket.put(key, Bun.gzipSync(new TextEncoder().encode(newer)))
        );
        expect(
          yield* Effect.promise(() => vault.restoreFromBackup(OWNER, key))
        ).toEqual({
          refused:
            "The backup is from a newer vault than this one: deploy that version first",
        });

        const cut = lines.slice(0, -2).join("\n");
        yield* Effect.promise(() =>
          bucket.put(key, Bun.gzipSync(new TextEncoder().encode(cut)))
        );
        expect(
          yield* Effect.promise(() => vault.restoreFromBackup(OWNER, key))
        ).toEqual({
          refused: "The backup was cut short",
        });
      })
  );

  it.live("a deletion under way stops backups and restores", () =>
    Effect.gen(function* () {
      const { db, objects, vault } = yield* setUp();
      const { key } = yield* backUp(vault);
      meta(db, "account_deletion", String(Date.now()));
      expect(yield* Effect.promise(() => vault.backUp(OWNER))).toBeNull();
      expect(objects.size).toBe(1);
      const refused = yield* Effect.promise(() =>
        vault.restoreFromBackup(OWNER, key)
      );
      expect("refused" in refused && refused.refused).toContain(
        "being deleted"
      );
      expect(titles(db)).toEqual(["First", "Second"]);
    })
  );

  it.live(
    "a recovery that didn't apply says so, and one that did catches search up",
    () =>
      Effect.gen(function* () {
        const { db, vault } = yield* setUp();
        const before = vault.vectorLedger();
        expect(
          yield* Effect.promise(() => vault.restoreToBookmark("a-bookmark"))
        ).toEqual({
          undo: "undo-bookmark",
        });
        expect(
          yield* Effect.promise(() => vault.reconcileAfterRecovery(before))
        ).toEqual({
          applied: false,
        });
        yield* Effect.promise(() => vault.restoreToBookmark("a-bookmark"));
        db.run("DELETE FROM vault_meta WHERE key = 'recovery_pending'");
        meta(db, "account_facts", '{"checkedAt":1,"isPro":true}');
        expect(
          yield* Effect.promise(() => vault.reconcileAfterRecovery(before))
        ).toEqual({
          applied: true,
          embeddings: { reembed: 1, vectorsToDelete: 0 },
        });
        // The plan the vault had back then may not be today's.
        expect(
          db
            .query<{ value: string }, []>(
              "SELECT value FROM vault_meta WHERE key = 'account_facts'"
            )
            .get()?.value
        ).toStartWith("forgotten:");
      })
  );

  it.live(
    "a restore takes a backup from before the counts were counted, leaving out the dropped tables",
    () =>
      Effect.gen(function* () {
        const { bucket, db, first, objects, vault } = yield* setUp();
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
            cardId: first.id,
            cardSavedAt: 1,
            folderId: folder.id,
            type: "text",
          }),
        ]);
        const { key } = yield* backUp(vault);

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
            c: [
              "id",
              "creation_time",
              "folder_id",
              "user_id",
              "shard",
              "count",
            ],
          },
          ["k1", 1, folder.id, OWNER, 0, 5],
          ["k2", 1, folder.id, OWNER, 3, -2],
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
        yield* Effect.promise(() =>
          bucket.put(key, Bun.gzipSync(new TextEncoder().encode(rewritten)))
        );
        meta(db, "locale", "fr");

        const restored = yield* Effect.promise(() =>
          vault.restoreFromBackup(OWNER, key)
        );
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
        expect(
          db.query("SELECT value FROM vault_meta WHERE key = 'locale'").get()
        ).toEqual({ value: "fr" });
        expect(db.query("SELECT folder_id FROM folder_cards").all()).toEqual([
          { folder_id: folder.id },
        ]);
      })
  );

  it("two backups in the same millisecond get their own keys", () => {
    expect(backupKey(OWNER, 1)).not.toBe(backupKey(OWNER, 1));
    expect(backupKey(OWNER, 1) < backupKey(OWNER, 2)).toBe(true);
  });

  it.live(
    "runs nightly at 01:00 UTC through the vault's sweep, retrying the bucket",
    () =>
      Effect.gen(function* () {
        expect(dueVaultSweeps(Date.UTC(2026, 11, 8, 1, 0))).toContain(
          BACKUP_TASK
        );
        expect(dueVaultSweeps(Date.UTC(2026, 11, 8, 2, 0))).not.toContain(
          BACKUP_TASK
        );
        const { bucket, db, objects, state, vault } = yield* setUp();

        state.failPuts = 1;
        expect(
          yield* Effect.promise(() => vault.runSweeps(OWNER, [BACKUP_TASK]))
        ).toEqual({
          failed: [],
        });
        expect(state.puts).toBe(2);
        expect(objects.size).toBe(1);

        state.failPuts = 3;
        expect(
          yield* Effect.promise(() => vault.runSweeps(OWNER, [BACKUP_TASK]))
        ).toEqual({
          failed: [],
        });
        expect(state.puts).toBe(2);

        db.run("UPDATE cards SET content = 'Renamed' WHERE content = 'First'");
        expect(
          yield* Effect.promise(() => vault.runSweeps(OWNER, [BACKUP_TASK]))
        ).toEqual({
          failed: [BACKUP_TASK],
        });
        expect(objects.size).toBe(1);
        expect(yield* Effect.promise(() => deleteBackups(bucket, OWNER))).toBe(
          1
        );
      })
  );

  it.live(
    "a nightly backup skips a vault unchanged since one under a week old",
    () =>
      Effect.gen(function* () {
        const { db, objects, vault } = yield* setUp();
        yield* backUp(vault);
        expect(yield* Effect.promise(() => vault.backUp(OWNER))).toBeNull();
        expect(objects.size).toBe(1);

        const changes = [
          () => put(db, "cards", [doc("cards", { content: "Third" })]),
          () => db.run("DELETE FROM card_text_contents"),
          () =>
            db.run("UPDATE cards SET content = 'Fist' WHERE content = 'First'"),
          () => db.run("UPDATE cards SET updated_at = updated_at + 1"),
        ];
        for (const change of changes) {
          change();
          yield* backUp(vault);
          expect(yield* Effect.promise(() => vault.backUp(OWNER))).toBeNull();
        }
        expect(objects.size).toBe(1 + changes.length);
        meta(db, "locale", "de");
        expect(yield* Effect.promise(() => vault.backUp(OWNER))).toBeNull();
        expect(
          yield* Effect.promise(() => vault.backUp(OWNER, { always: true }))
        ).not.toBeNull();
      })
  );

  it("an unchanged vault is still backed up once its last backup is a week old", () => {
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
