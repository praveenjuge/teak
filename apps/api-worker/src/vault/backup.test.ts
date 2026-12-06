import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { dueVaultSweeps } from "../background/sweeps";
import { type ConvexDocument, encodeDocument } from "../copy/codec";
import { codecFor, copySpec } from "../copy/tables";
import { wakeVault } from "../test/storage";
import { doc } from "../test/vaultScenario";
import { BACKUP_TASK, backupPrefix, deleteBackups } from "./backup";
import type { UserVault } from "./userVault";

// A vault's backup taken, changed and restored over bun:sqlite, with an
// in-memory R2 bucket.

const OWNER = "teak_backup_owner";

const fakeBucket = () => {
  const objects = new Map<string, { bytes: Uint8Array; uploaded: Date }>();
  const bucket = {
    put: (key: string, value: ArrayBuffer) => {
      objects.set(key, { bytes: new Uint8Array(value), uploaded: new Date() });
      return Promise.resolve({});
    },
    get: (key: string) => {
      const object = objects.get(key);
      return Promise.resolve(
        object ? { body: new Response(object.bytes).body } : null
      );
    },
    list: ({ prefix }: { prefix: string }) =>
      Promise.resolve({
        objects: [...objects.entries()]
          .filter(([key]) => key.startsWith(prefix))
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([key, object]) => ({
            key,
            size: object.bytes.byteLength,
            uploaded: object.uploaded,
          })),
        truncated: false,
      }),
    delete: (keys: string[]) => {
      for (const key of keys) {
        objects.delete(key);
      }
      return Promise.resolve();
    },
  };
  return { bucket: bucket as unknown as R2Bucket, objects };
};

const put = (vault: UserVault, table: string, documents: ConvexDocument[]) => {
  const spec = copySpec(table);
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
  const result = vault.copyWrite(table, rows);
  if (result.failed.length) {
    throw new Error(JSON.stringify(result.failed));
  }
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

const setUp = async () => {
  const db = new Database(":memory:");
  const { bucket, objects } = fakeBucket();
  const vault = await wakeVault(db, { VAULT_BACKUPS: bucket });
  const first = doc("cards", { content: "First", userId: OWNER });
  const second = doc("cards", { content: "Second", userId: OWNER });
  put(vault, "cards", [first, second]);
  put(vault, "cardTextContents", [
    doc("cardTextContents", {
      cardId: first._id,
      kind: "document",
      text: "lighthouse keeper",
      userId: OWNER,
    }),
  ]);
  return { bucket, db, objects, vault };
};

describe("vault backups", () => {
  test("restore puts back every row the backup took, and its search", async () => {
    const { db, objects, vault } = await setUp();
    const backup = await vault.backUp(OWNER);
    expect(backup?.key.startsWith(backupPrefix(OWNER))).toBe(true);
    expect(backup?.rows.cards).toBe(2);
    expect(objects.size).toBe(1);

    db.run("UPDATE cards SET content = 'Renamed' WHERE content = 'First'");
    db.run("DELETE FROM card_text_contents");
    put(vault, "cards", [doc("cards", { content: "Third", userId: OWNER })]);
    expect(titles(db)).toEqual(["Renamed", "Second", "Third"]);
    expect(searchHits(db, "lighthouse")).toBe(0);

    const restored = await vault.restoreFromBackup(OWNER, backup?.key ?? "");
    expect(restored.rows.cards).toBe(2);
    expect(restored.skippedTables).toEqual([]);
    expect(restored.undo).toBeNull();
    expect(titles(db)).toEqual(["First", "Second"]);
    expect(searchHits(db, "lighthouse")).toBe(1);
    expect(vault.checkSearchIndexes()).toBeNull();
  });

  test("the nightly task skips a vault with no cards", async () => {
    const { bucket, objects } = fakeBucket();
    const vault = await wakeVault(new Database(":memory:"), {
      VAULT_BACKUPS: bucket,
    });
    expect(await vault.backUp(OWNER)).toBeNull();
    expect((await vault.backUp(OWNER, { always: true }))?.rows.cards).toBe(0);
    expect(objects.size).toBe(1);
  });

  test("refuses another account's backup and one cut short", async () => {
    const { bucket, objects, vault } = await setUp();
    const backup = await vault.backUp(OWNER);
    const key = backup?.key ?? "";
    await expect(
      vault.restoreFromBackup("teak_someone_else", key)
    ).rejects.toThrow("isn't this account's");

    const whole = objects.get(key)?.bytes ?? new Uint8Array();
    const text = new TextDecoder().decode(Bun.gunzipSync(whole));
    const cut = text.split("\n").slice(0, -2).join("\n");
    await bucket.put(key, Bun.gzipSync(new TextEncoder().encode(cut)).buffer);
    await expect(vault.restoreFromBackup(OWNER, key)).rejects.toThrow(
      "cut short"
    );
  });

  test("runs nightly at 01:00 UTC, and goes with the account", async () => {
    expect(dueVaultSweeps(Date.UTC(2026, 11, 8, 1, 0))).toContain(BACKUP_TASK);
    expect(dueVaultSweeps(Date.UTC(2026, 11, 8, 2, 0))).not.toContain(
      BACKUP_TASK
    );
    const { bucket, objects, vault } = await setUp();
    await vault.backUp(OWNER);
    await vault.backUp(OWNER);
    const stored = objects.size;
    expect(stored).toBeGreaterThanOrEqual(1);
    expect(await deleteBackups(bucket, OWNER)).toBe(stored);
    expect(objects.size).toBe(0);
  });
});
