import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { Effect, Schema } from "effect";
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
  test("runs SQL and fails with the statement's own error as cause", async () => {
    const { run } = storageOver(new Database(":memory:"));
    const rows = await run(
      VaultStorage.use((storage) =>
        Effect.andThen(storage.exec("CREATE TABLE t (n INTEGER)"), () =>
          Effect.andThen(storage.exec("INSERT INTO t VALUES (?)", 7), () =>
            storage.rows<{ n: number }>("SELECT n FROM t")
          )
        )
      )
    );
    expect(rows).toEqual([{ n: 7 }]);
    const failed = await run(
      VaultStorage.use((storage) =>
        Effect.flip(storage.exec("SELECT * FROM missing"))
      )
    );
    expect(failed._tag).toBe("VaultStorageFailed");
    expect(String((failed.cause as Error).message)).toContain("missing");
  });

  test("exclusively keeps a typed failure and still rejects the input gate", async () => {
    const { blocked, run } = storageOver(new Database(":memory:"));
    const failed = await run(
      VaultStorage.use((storage) =>
        Effect.flip(storage.exclusively(new Refused({ reason: "late" })))
      )
    );
    expect(failed).toBeInstanceOf(Refused);
    expect(failed.reason).toBe("late");
    // A throw from blockConcurrencyWhile resets the object, as it always has.
    expect(blocked).toHaveLength(1);
    await expect(blocked[0]).rejects.toBeInstanceOf(Refused);
    expect(
      await run(
        VaultStorage.use((storage) => storage.exclusively(Effect.succeed(1)))
      )
    ).toBe(1);
  });
});
