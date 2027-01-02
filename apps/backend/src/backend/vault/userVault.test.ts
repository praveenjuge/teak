import { Database } from "bun:sqlite";
import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import {
  fakeD1,
  migratedGlobalDb,
  testVault,
  wakeVault,
  wakeVaultWithState,
} from "../test/storage";
import { testSession } from "../test/writeCalls";
import { noteSignOut } from "./liveSessions";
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
          kind: "v1",
          input: { body: undefined, params: {}, query: { include: "content" } },
          operationId: "listCards",
          session: null,
          teakUserId: "teak_reader",
          url: "https://teak-api.test/v1/cards?include=content",
        })
      );
      expect(answer.status).toBe(200);
      expect(
        (JSON.parse(answer.body).items as { content: string }[]).map(
          (c) => c.content
        )
      ).toEqual(["From the vault"]);
    })
  );

  it.live("refuses a signed-out device's reads and writes", () =>
    Effect.gen(function* () {
      const db = new Database(":memory:");
      const vault = yield* wakeVault(db, {
        GLOBAL_DB: fakeD1(migratedGlobalDb()),
        WORKOS_CLIENT_ID: "client_01TEAKAPITEST",
      });
      const session = (sessionId: string, age: number) => {
        const signedIn = testSession("teak_reader");
        const iat = Math.floor(Date.now() / 1000) - age;
        return { ...signedIn, claims: { ...signedIn.claims, iat }, sessionId };
      };
      const call = {
        kind: "v1",
        teakUserId: "teak_reader",
        url: "https://teak-api.test/v1/cards",
      } as const;
      const read = (caller: ReturnType<typeof session>) =>
        Effect.promise(() =>
          vault.serveRead({
            ...call,
            input: { body: undefined, params: {}, query: {} },
            operationId: "listCards",
            session: caller,
          })
        );
      const save = (caller: ReturnType<typeof session>) =>
        Effect.promise(() =>
          vault.serveWrite({
            ...call,
            cardSource: "web",
            idempotencyKey: null,
            input: { body: { content: "A note" }, params: {}, query: {} },
            operationId: "createCard",
            session: caller,
          })
        );
      const phone = session("phone", 60);
      expect((yield* read(phone)).status).toBe(200);

      yield* noteSignOut(testVault(db), { id: "phone", others: false });
      const refused = yield* read(phone);
      // An expired token's answer, which sends apps back to sign-in.
      expect(refused.status).toBe(401);
      expect(JSON.parse(refused.body).code).toBe("UNAUTHORIZED");
      expect((yield* save(phone)).status).toBe(401);
      expect(db.query("SELECT id FROM cards").all()).toEqual([]);
      expect((yield* read(session("laptop", 60))).status).toBe(200);
      expect((yield* save(session("laptop", 60))).status).toBeLessThan(300);

      // A device that could still get a new token wasn't really signed out.
      yield* noteSignOut(testVault(db), { id: "laptop", others: true });
      expect((yield* read(session("tablet", 60))).status).toBe(401);
      expect((yield* read(session("tablet", 0))).status).toBe(200);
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
