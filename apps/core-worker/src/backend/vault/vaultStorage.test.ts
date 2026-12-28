import { Database } from "bun:sqlite";
import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Effect, Schema } from "effect";
import { failed } from "../../test/effects";
import type { Env } from "../env";
import { fakeState } from "../test/storage";
import { VaultStorage, vaultLayer } from "./vaultStorage";

class Refused extends Schema.TaggedError<Refused>()("Refused", {
  reason: Schema.String,
}) {}

const storageOver = (db: Database) => {
  const fake = fakeState(db);
  const blocked: Promise<unknown>[] = [];
  const state = {
    ...fake.state,
    blockConcurrencyWhile: (fn: () => Promise<unknown>) => {
      const run = fn();
      blocked.push(run);
      return run;
    },
  };
  const run = <A, E>(effect: Effect.Effect<A, E, VaultStorage>) =>
    Effect.runPromise(
      Effect.provide(
        effect,
        vaultLayer(state as unknown as DurableObjectState, {} as Env)
      )
    );
  return { blocked, run };
};

describe("VaultStorage", () => {
  it.live("runs SQL and fails with the statement's own error as cause", () =>
    Effect.gen(function* () {
      const { run } = storageOver(new Database(":memory:"));
      const rows = yield* Effect.promise(() =>
        run(
          VaultStorage.use((storage) =>
            Effect.andThen(storage.exec("CREATE TABLE t (n INTEGER)"), () =>
              Effect.andThen(storage.exec("INSERT INTO t VALUES (?)", 7), () =>
                storage.rows<{ n: number }>("SELECT n FROM t")
              )
            )
          )
        )
      );
      expect(rows).toEqual([{ n: 7 }]);
      const failure = yield* Effect.promise(() =>
        run(
          VaultStorage.use((storage) =>
            Effect.flip(storage.exec("SELECT * FROM missing"))
          )
        )
      );
      expect(failure._tag).toBe("VaultStorageFailed");
      expect(String((failure.cause as Error).message)).toContain("missing");
    })
  );

  it.live(
    "exclusively keeps a typed failure and still rejects the input gate",
    () =>
      Effect.gen(function* () {
        const { blocked, run } = storageOver(new Database(":memory:"));
        const failure = yield* Effect.promise(() =>
          run(
            VaultStorage.use((storage) =>
              Effect.flip(storage.exclusively(new Refused({ reason: "late" })))
            )
          )
        );
        expect(failure).toBeInstanceOf(Refused);
        expect(failure.reason).toBe("late");
        expect(blocked).toHaveLength(1);
        expect(yield* failed(Effect.promise(() => blocked[0]))).toBeInstanceOf(
          Refused
        );
        expect(
          yield* Effect.promise(() =>
            run(
              VaultStorage.use((storage) =>
                storage.exclusively(Effect.succeed(1))
              )
            )
          )
        ).toBe(1);
      })
  );
});
