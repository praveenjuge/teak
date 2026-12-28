import {
  beforeEach,
  describe,
  expect,
  it,
} from "@teak/shared/testing/effectTest";
import { Cause, Deferred, Effect, Exit, References } from "effect";
import { type Scenario, scenario, TEAK_USER } from "../test/vaultScenario";
import * as vault from "../vault/schema";
import { vaultRows, vaultRun } from "../vault/vaultSql";
import { refuse, type WriteContext } from "./context";
import { type VaultWork, vaultWrite } from "./run";
import { transact } from "./transaction";

// What a vault write promises: it commits whole or leaves nothing, whichever
// way it stops, and so does each savepoint inside it.

let world: Scenario;

beforeEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      world = yield* scenario();
    })
  )
);

const write = <A, E>(work: VaultWork<A, E>) =>
  vaultWrite(
    world.writeStores,
    {
      env: world.env,
      global: world.writeStores.global,
      now: 1000,
      teakUserId: TEAK_USER,
    },
    work
  );

const addFolder = (ctx: WriteContext, name: string) =>
  ctx.docs.insert(vault.folders, {
    createdAt: ctx.now,
    kind: "manual",
    name,
    nameKey: name,
    updatedAt: ctx.now,
  });

const folderNames = Effect.suspend(() =>
  vaultRows<{ name: string }>(
    world.writeStores.vault.sql`SELECT name FROM folders ORDER BY name`
  )
).pipe(Effect.map((rows) => rows.map((row) => row.name)));

const boom = new Error("boom");

describe("vaultWrite", () => {
  it.live("commits what its work and its follow-ups wrote", () =>
    Effect.gen(function* () {
      const answer = yield* write(
        Effect.fnUntraced(function* (ctx) {
          yield* ctx.schedule(addFolder(ctx, "b"));
          yield* addFolder(ctx, "a");
          return "done";
        })
      );
      expect(answer).toBe("done");
      expect(yield* folderNames).toEqual(["a", "b"]);
    })
  );

  it.live("a refusal undoes the write and is what it fails with", () =>
    Effect.gen(function* () {
      const refusal = refuse("NOT_FOUND", "Folder not found");
      const error = yield* write(
        Effect.fnUntraced(function* (ctx) {
          yield* addFolder(ctx, "a");
          return yield* Effect.fail(refusal);
        })
      ).pipe(Effect.flip);
      expect(error).toBe(refusal);
      expect(yield* folderNames).toEqual([]);
    })
  );

  it.live("a bug undoes the write, thrown or died", () =>
    Effect.gen(function* () {
      for (const bug of [
        Effect.die(boom),
        Effect.sync(() => {
          throw boom;
        }),
      ]) {
        const exit = yield* write(
          Effect.fnUntraced(function* (ctx) {
            yield* addFolder(ctx, "a");
            yield* bug;
          })
        ).pipe(Effect.exit);
        expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toBe(boom);
        expect(yield* folderNames).toEqual([]);
      }
    })
  );

  it.live("a statement SQLite refuses undoes the ones before it", () =>
    Effect.gen(function* () {
      const exit = yield* write(
        Effect.fnUntraced(function* (ctx) {
          yield* addFolder(ctx, "a");
          yield* vaultRun(ctx.vault.sql`INSERT INTO no_such_table VALUES (1)`);
        })
      ).pipe(Effect.exit);
      expect(Exit.isFailure(exit) && Cause.pretty(exit.cause)).toContain(
        "no_such_table"
      );
      expect(yield* folderNames).toEqual([]);
    })
  );

  it.live("a follow-up that fails undoes the work too", () =>
    Effect.gen(function* () {
      const refusal = refuse("CONFLICT", "no");
      const error = yield* write(
        Effect.fnUntraced(function* (ctx) {
          yield* ctx.schedule(Effect.fail(refusal));
          yield* addFolder(ctx, "a");
        })
      ).pipe(Effect.flip);
      expect(error).toBe(refusal);
      expect(yield* folderNames).toEqual([]);
    })
  );

  it.live("an interruption undoes the write", () =>
    Effect.gen(function* () {
      const exit = yield* write(
        Effect.fnUntraced(function* (ctx) {
          yield* addFolder(ctx, "a");
          return yield* Effect.interrupt;
        })
      ).pipe(Effect.exit);
      expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(
        true
      );
      expect(yield* folderNames).toEqual([]);
    })
  );

  it.live("work that waits is undone, and never writes afterwards", () =>
    Effect.gen(function* () {
      const later = yield* Deferred.make<void>();
      const exit = yield* write(
        Effect.fnUntraced(function* (ctx) {
          yield* addFolder(ctx, "a");
          yield* Deferred.await(later);
          yield* addFolder(ctx, "late");
        })
      ).pipe(Effect.exit);
      expect(
        Exit.isFailure(exit) &&
          Cause.isAsyncFiberError(Cause.squash(exit.cause))
      ).toBe(true);
      yield* Deferred.succeed(later, undefined);
      yield* Effect.sleep(5);
      expect(yield* folderNames).toEqual([]);
    })
  );

  it.live("work longer than a scheduler turn stays in its transaction", () =>
    Effect.gen(function* () {
      yield* write(
        Effect.fnUntraced(function* (ctx) {
          for (let step = 0; step < 5000; step += 1) {
            yield* Effect.void;
          }
          expect(yield* References.PreventSchedulerYield).toBe(true);
          yield* addFolder(ctx, "a");
        })
      );
      expect(yield* folderNames).toEqual(["a"]);
    })
  );
});

describe("a savepoint", () => {
  it.live("that fails undoes its own writes and follow-ups, not the rest", () =>
    Effect.gen(function* () {
      yield* write(
        Effect.fnUntraced(function* (ctx) {
          yield* addFolder(ctx, "before");
          yield* ctx.schedule(addFolder(ctx, "follow-up"));
          for (const stop of [Effect.fail("no"), Effect.die(boom)]) {
            const exit = yield* ctx
              .savepoint(
                Effect.gen(function* () {
                  yield* addFolder(ctx, "undone");
                  yield* ctx.schedule(addFolder(ctx, "undone follow-up"));
                  yield* stop;
                })
              )
              .pipe(Effect.exit);
            expect(Exit.isFailure(exit)).toBe(true);
          }
          yield* ctx.savepoint(addFolder(ctx, "kept"));
          yield* addFolder(ctx, "after");
        })
      );
      expect(yield* folderNames).toEqual([
        "after",
        "before",
        "follow-up",
        "kept",
      ]);
    })
  );

  it.live("that worked is undone with the write around it", () =>
    Effect.gen(function* () {
      yield* write(
        Effect.fnUntraced(function* (ctx) {
          yield* ctx.savepoint(addFolder(ctx, "a"));
          return yield* Effect.fail("no");
        })
      ).pipe(Effect.flip);
      expect(yield* folderNames).toEqual([]);
    })
  );
});

describe("transact", () => {
  it.live("dies when SQLite can't commit what succeeded", () =>
    Effect.gen(function* () {
      const exit = yield* transact((run) => {
        run();
        throw boom;
      }, Effect.succeed("done")).pipe(Effect.exit);
      expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toBe(boom);
    })
  );
});
