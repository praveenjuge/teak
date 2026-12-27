import { Database } from "bun:sqlite";
import { describe, expect, it } from "@teak/effect-test";
import { Effect } from "effect";
import {
  fakeD1,
  migratedGlobalDb,
  wakeVault,
  wakeVaultWithState,
} from "../test/storage";
import { VAULT_MIGRATIONS } from "./userVault";

const createdAt = (db: Database) =>
  (
    db.query("SELECT value FROM vault_meta WHERE key = 'created_at'").get() as {
      value: string;
    }
  ).value;

describe("UserVault", () => {
  it.live("applies every bundled migration when it first wakes", () =>
    Effect.gen(function* () {
      const db = new Database(":memory:");
      const vault = yield* wakeVault(db);
      expect(vault.appliedMigrations()).toBe(VAULT_MIGRATIONS);
      expect(Number(createdAt(db))).toBeGreaterThan(0);
    })
  );

  it.live(
    "wakes again without migrating twice or forgetting when it began",
    () =>
      Effect.gen(function* () {
        const db = new Database(":memory:");
        yield* wakeVault(db);
        const first = createdAt(db);
        const vault = yield* wakeVault(db);
        expect(vault.appliedMigrations()).toBe(VAULT_MIGRATIONS);
        expect(createdAt(db)).toBe(first);
      })
  );

  it.live("reports a search index out of step with its table", () =>
    Effect.gen(function* () {
      const db = new Database(":memory:");
      const vault = yield* wakeVault(db);
      expect(vault.checkSearchIndexes()).toBeNull();
      db.run(
        "INSERT INTO card_text_contents (id, creation_time, card_id, kind, text, char_count, truncated) VALUES ('t', 1, 'c', 'document', 'some text', 9, 0)"
      );
      expect(vault.checkSearchIndexes()).toBeNull();
      db.run("DROP TRIGGER card_text_contents_fts_delete");
      db.run("DELETE FROM card_text_contents");
      expect(vault.checkSearchIndexes()).toMatch(/^card_text_fts: /);
    })
  );

  it.live("answers a read from its own SQLite and D1", () =>
    Effect.gen(function* () {
      const db = new Database(":memory:");
      const vault = yield* wakeVault(db, {
        GLOBAL_DB: fakeD1(migratedGlobalDb()),
        WORKOS_CLIENT_ID: "client_01TEAKAPITEST",
      });
      db.run(
        "INSERT INTO cards (id, creation_time, content, type, created_at, updated_at, saved_at) VALUES ('k1', 1, 'From the vault', 'text', 1, 1, 1)"
      );
      const answer = yield* Effect.promise(() =>
        vault.serveRead({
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
        })
      );
      expect(answer.status).toBe(200);
      expect(
        (JSON.parse(answer.body) as { content: string }[]).map((c) => c.content)
      ).toEqual(["From the vault"]);
    })
  );

  it.live("arms the alarm for a new account's onboarding cards", () =>
    Effect.gen(function* () {
      const db = new Database(":memory:");
      const { alarm, vault } = yield* wakeVaultWithState(db, {
        GLOBAL_DB: fakeD1(migratedGlobalDb()),
        WORKOS_CLIENT_ID: "client_01TEAKAPITEST",
      });
      const before = Date.now();
      yield* Effect.promise(() =>
        vault.setUpNewAccount({
          email: "e2e-person@example.org",
          platform: "web",
          teakUserId: "teak_born_here",
        })
      );
      expect(alarm()).toBeGreaterThanOrEqual(before);
      // Due at once: a floor here would delay every saved card's processing.
      expect(alarm()).toBeLessThanOrEqual(Date.now());
    })
  );

  it.live("waits a second before the alarm runs a stuck job again", () =>
    Effect.gen(function* () {
      const db = new Database(":memory:");
      const env = {
        GLOBAL_DB: fakeD1(migratedGlobalDb()),
        WORKOS_CLIENT_ID: "client_01TEAKAPITEST",
      };
      const created = yield* wakeVaultWithState(db, env);
      yield* Effect.promise(() =>
        created.vault.setUpNewAccount({
          email: "e2e-person@example.org",
          platform: "web",
          teakUserId: "teak_born_here",
        })
      );
      // Claiming a row fails, so the job stays due after each run.
      db.run(
        "CREATE TRIGGER stuck BEFORE UPDATE OF state ON workflow_dispatches BEGIN SELECT RAISE(ABORT, 'stuck'); END"
      );
      db.run(
        "CREATE TRIGGER stuck_delete BEFORE DELETE ON workflow_dispatches BEGIN SELECT RAISE(ABORT, 'stuck'); END"
      );
      // A firing alarm is no longer set, as in this freshly woken vault.
      const { alarm, vault } = yield* wakeVaultWithState(db, env);
      expect(alarm()).toBeNull();
      const before = Date.now();
      yield* Effect.promise(() => vault.alarm());
      expect(alarm()).toBeGreaterThanOrEqual(before + 1000);

      // Nor does a write bring a job that has been stuck a while forward.
      db.run("UPDATE workflow_dispatches SET not_before = not_before - 5000");
      const later = yield* wakeVaultWithState(db, env);
      const wroteAt = Date.now();
      yield* Effect.promise(() =>
        later.vault.runSweeps("teak_born_here", ["none"])
      );
      expect(later.alarm()).toBeGreaterThanOrEqual(wroteAt + 1000);
    })
  );
});
