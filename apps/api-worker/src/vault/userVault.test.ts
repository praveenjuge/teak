import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { wakeVault } from "../test/storage";
import { VAULT_MIGRATIONS } from "./userVault";

const createdAt = (db: Database) =>
  (
    db.query("SELECT value FROM vault_meta WHERE key = 'created_at'").get() as {
      value: string;
    }
  ).value;

describe("UserVault", () => {
  test("applies every bundled migration when it first wakes", async () => {
    const db = new Database(":memory:");
    const vault = await wakeVault(db);
    expect(vault.appliedMigrations()).toBe(VAULT_MIGRATIONS);
    expect(Number(createdAt(db))).toBeGreaterThan(0);
  });

  test("wakes again without migrating twice or forgetting when it began", async () => {
    const db = new Database(":memory:");
    await wakeVault(db);
    const first = createdAt(db);
    const vault = await wakeVault(db);
    expect(vault.appliedMigrations()).toBe(VAULT_MIGRATIONS);
    expect(createdAt(db)).toBe(first);
  });

  test("reports a search index out of step with its table", async () => {
    const db = new Database(":memory:");
    const vault = await wakeVault(db);
    expect(vault.checkSearchIndexes()).toBeNull();
    db.run(
      "INSERT INTO card_text_contents (id, creation_time, card_id, user_id, kind, text, char_count, truncated) VALUES ('t', 1, 'c', 'u', 'document', 'some text', 9, 0)"
    );
    expect(vault.checkSearchIndexes()).toBeNull();
    // A write that went around the triggers.
    db.run("DROP TRIGGER card_text_contents_fts_delete");
    db.run("DELETE FROM card_text_contents");
    expect(vault.checkSearchIndexes()).toMatch(/^card_text_fts: /);
  });
});
