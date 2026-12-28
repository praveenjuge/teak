import { Database } from "bun:sqlite";
import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { failureText } from "../../test/effects";
import { Vaults } from "../../services/vaults";
import { fakeBucket } from "../test/bucket";
import { wakeVaultWithState } from "../test/storage";
import { RESTORE_DRILL_VAULT, runRestoreDrill } from "./restoreDrill";
import type { UserVault } from "./userVault";

// The weekly restore practice, run on a real vault over bun:sqlite. The
// platform's point-in-time recovery is played by a copy of the database.

interface Faults {
  /** Changes the restored vault, as a restore that misses something would. */
  afterRestore?: (db: Database) => void;
  /** As the local stack: no point-in-time recovery. */
  noRecovery?: boolean;
  recoversNothing?: boolean;
}

const drillVaults = Effect.fnUntraced(function* (faults: Faults = {}) {
  const { bucket, objects } = fakeBucket();
  const env = { VAULT_BACKUPS: bucket };
  let db = new Database(":memory:");
  let woken = yield* wakeVaultWithState(db, env);
  const copies = new Map<string, Uint8Array>();
  let next: string | null = null;
  const names: string[] = [];
  const recovery = {
    bookmark: async () => {
      if (faults.noRecovery) {
        return await woken.vault.bookmark();
      }
      copies.set("moment-1", db.serialize());
      return "moment-1";
    },
    restart: async () => {
      const copy = next && copies.get(next);
      if (copy && !faults.recoversNothing) {
        db = Database.deserialize(copy);
      }
      woken = await Effect.runPromise(wakeVaultWithState(db, env));
      throw new Error("Restarting to restore the vault");
    },
    restoreFromBackup: async (owner: string, key: string) => {
      const restored = await woken.vault.restoreFromBackup(owner, key);
      faults.afterRestore?.(db);
      return restored;
    },
    restoreToBookmark: async (bookmark: string) => {
      next = bookmark;
      return await woken.vault.restoreToBookmark(bookmark);
    },
  };
  const stub = new Proxy(
    {},
    {
      get: (_target, name: keyof UserVault & keyof typeof recovery) =>
        recovery[name] ??
        ((...args: never[]) =>
          Reflect.apply(woken.vault[name] as never, woken.vault, args)),
    }
  );
  const run = runRestoreDrill(env).pipe(
    Effect.provide(
      Vaults.layer({
        getByName: (name: string) => {
          names.push(name);
          return stub;
        },
      } as never)
    )
  );
  return { alarm: () => woken.alarm(), names, objects, run };
});

/** Runs the practice to its end, past the wait before its second try. */
const failureOf = <A, E>(run: Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(failureText(run));
    yield* TestClock.adjust("1 minute");
    return yield* Fiber.join(fiber);
  });

describe("the weekly restore practice", () => {
  it.live("gets every row back, from a backup and to a moment", () =>
    Effect.gen(function* () {
      const drill = yield* drillVaults();
      expect(yield* drill.run).toEqual({ cards: 25, toMoment: true });
      expect(new Set(drill.names)).toEqual(new Set([RESTORE_DRILL_VAULT]));
      expect(drill.objects.size).toBe(0);
      // Nothing queued, so the practice never wakes the vault for work.
      expect(drill.alarm()).toBeNull();
      // Next week's run starts over in the same vault.
      expect(yield* drill.run).toMatchObject({ cards: 25 });
    })
  );

  it.live("skips the moment on the local stack, which has none", () =>
    Effect.gen(function* () {
      const drill = yield* drillVaults({ noRecovery: true });
      expect(yield* drill.run).toEqual({ cards: 25, toMoment: false });
    })
  );

  const failures: [string, Faults, string][] = [
    [
      "a card the backup didn't bring back",
      {
        afterRestore: (db) =>
          db.run(
            "DELETE FROM cards WHERE rowid = (SELECT max(rowid) FROM cards)"
          ),
      },
      "From a backup: cards has 24 of 25 rows",
    ],
    [
      "a card that came back changed",
      { afterRestore: (db) => db.run("UPDATE cards SET notes = 'Lost'") },
      "From a backup: cards came back changed",
    ],
    [
      "a vault that didn't go back to the moment",
      { recoversNothing: true },
      "To a moment: the vault didn't restart into it",
    ],
  ];
  for (const [name, faults, message] of failures) {
    it.effect(`fails on ${name}`, () =>
      Effect.gen(function* () {
        const drill = yield* drillVaults(faults);
        expect(yield* failureOf(drill.run)).toContain(message);
        expect(drill.objects.size).toBe(0);
      })
    );
  }

  it.live("refuses a vault that is someone's", () =>
    Effect.gen(function* () {
      const db = new Database(":memory:");
      const { vault } = yield* wakeVaultWithState(db);
      db.run(
        "INSERT INTO cards (id, creation_time, content, type, created_at, updated_at, saved_at) VALUES ('k1', 1, 'Mine', 'text', 1, 1, 1)"
      );
      const refused = yield* Effect.promise(() =>
        vault.practiseRestore("seed").then(
          () => null,
          (error: Error) => error.message
        )
      );
      expect(refused).toContain("Only the practice vault");
      expect(db.query("SELECT content FROM cards").all()).toEqual([
        { content: "Mine" },
      ]);
    })
  );
});
