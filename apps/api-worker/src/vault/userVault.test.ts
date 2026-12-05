import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { fakeD1, migratedGlobalDb, wakeVault } from "../test/storage";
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

  test("answers a read from its own SQLite and D1", async () => {
    const db = new Database(":memory:");
    const vault = await wakeVault(db, {
      GLOBAL_DB: fakeD1(migratedGlobalDb()),
      WORKOS_CLIENT_ID: "client_01TEAKAPITEST",
    });
    db.run(
      "INSERT INTO cards (id, creation_time, user_id, content, type, created_at, updated_at, saved_at) VALUES ('k1', 1, 'teak_reader', 'From the vault', 'text', 1, 1, 1)"
    );
    const answer = await vault.serveRead({
      kind: "app",
      name: "cards:getCards",
      body: "{}",
      requestUrl: "https://teak-api.test/app/cards/getCards",
      session: {
        claims: {},
        emailVerified: true,
        owner: { status: "ok", teakUserId: "teak_reader" },
        sessionId: "session_01X",
        workosUserId: "user_01X",
      },
      shadow: false,
    });
    expect(answer.status).toBe(200);
    expect(
      (JSON.parse(answer.body) as { content: string }[]).map((c) => c.content)
    ).toEqual(["From the vault"]);
  });

  test("refuses gateway calls and runs no background work where writes are off", async () => {
    const db = new Database(":memory:");
    const vault = await wakeVault(db, {
      GLOBAL_DB: fakeD1(migratedGlobalDb()),
      WORKOS_CLIENT_ID: "client_01TEAKAPITEST",
    });
    expect(
      await vault.serveGateway("teak_user", {
        args: { instanceId: "card-x-1", status: "complete" },
        kind: "mutation",
        name: "workflowDispatch:complete",
      })
    ).toEqual({
      error: { code: "gateway_closed", message: "teak-api takes no writes" },
      ok: false,
    });
    expect(
      await vault.runSweeps("teak_user", ["cleanupOldDeletedCards"])
    ).toEqual({
      failed: [],
    });
  });

  test("opens its gateway for a listed account while writes are off", async () => {
    const db = new Database(":memory:");
    const vault = await wakeVault(db, {
      GLOBAL_DB: fakeD1(migratedGlobalDb()),
      TEAK_API_WRITE_ACCOUNTS: "teak_listed",
      WORKOS_CLIENT_ID: "client_01TEAKAPITEST",
    });
    const complete = {
      args: { instanceId: "card-x-1", status: "complete" },
      kind: "mutation",
      name: "workflowDispatch:complete",
    };
    expect(await vault.serveGateway("teak_listed", complete)).toEqual({
      ok: true,
      value: null,
    });
    expect(await vault.serveGateway("teak_other", complete)).toMatchObject({
      error: { code: "gateway_closed" },
      ok: false,
    });
  });
});
