import { describe, expect, test } from "bun:test";
import { Effect, Exit, Layer } from "effect";
import { WorkersAi } from "../ai/workersAi";
import type { Env } from "../backend/env";
import { fakeD1, migratedGlobalDb } from "../backend/test/storage";
import {
  bindingsLayer,
  callVault,
  FilesBucket,
  GlobalDatabase,
  Queues,
  queryGlobal,
  R2ReadFailed,
  runThrowingCause,
  runWithBindings,
  VaultCallFailed,
  Vaults,
  VectorIndexes,
} from ".";

// The Effect services over the Worker's bindings: each wraps the binding the
// request's `env` holds, fails with a tagged error that keeps the cause, and
// can be swapped for a fake with `Layer.succeed`.

const failureOf = <A, E>(exit: Exit.Exit<A, E>): E => {
  if (Exit.isSuccess(exit)) {
    throw new Error("expected a failure");
  }
  const failure = exit.cause.reasons.find((reason) => reason._tag === "Fail");
  if (failure?._tag !== "Fail") {
    throw new Error("expected a typed failure");
  }
  return failure.error;
};

const transient = () =>
  new Error("get: We encountered an internal error (10001)");

describe("FilesBucket", () => {
  const bucketFailing = (failures: Error[], answer: unknown) => {
    const keys: string[] = [];
    const reads = () => {
      const failure = failures.shift();
      return failure ? Promise.reject(failure) : Promise.resolve(answer);
    };
    return {
      keys,
      bucket: {
        get: (key: string) => {
          keys.push(key);
          return reads();
        },
        head: (key: string) => {
          keys.push(key);
          return reads();
        },
      } as unknown as R2Bucket,
    };
  };

  test("retries a transient read error, then answers", async () => {
    const fake = bucketFailing([transient(), transient()], { key: "a" });
    const object = await Effect.runPromise(
      FilesBucket.use((files) => files.get("a")).pipe(
        Effect.provide(FilesBucket.layer(fake.bucket))
      )
    );
    expect(object).toEqual({ key: "a" } as unknown as R2ObjectBody);
    expect(fake.keys).toEqual(["a", "a", "a"]);
  });

  test("fails with R2ReadFailed, keeping the cause, on any other error", async () => {
    const denied = new Error("head: Unauthorized (10002)");
    const fake = bucketFailing([denied], null);
    const error = failureOf(
      await Effect.runPromiseExit(
        FilesBucket.use((files) => files.head("b")).pipe(
          Effect.provide(FilesBucket.layer(fake.bucket))
        )
      )
    );
    expect(error).toBeInstanceOf(R2ReadFailed);
    expect(error).toMatchObject({ cause: denied, key: "b" });
    expect(fake.keys).toEqual(["b"]);
  });
});

describe("GlobalDatabase", () => {
  test("queries D1 through Drizzle and the raw binding", async () => {
    const d1 = fakeD1(migratedGlobalDb()) as unknown as D1Database;
    const counted = await Effect.runPromise(
      GlobalDatabase.use((global) =>
        global.query((_, raw) =>
          raw.prepare("SELECT count(*) AS users FROM users").first<{
            users: number;
          }>()
        )
      ).pipe(Effect.provide(GlobalDatabase.layer(d1)))
    );
    expect(counted).toEqual({ users: 0 });
  });

  test("fails with GlobalDatabaseFailed, keeping the cause", async () => {
    const d1 = fakeD1(migratedGlobalDb()) as unknown as D1Database;
    const broken = new Error("D1_ERROR: no such table");
    const error = failureOf(
      await Effect.runPromiseExit(
        GlobalDatabase.use((global) =>
          global.query(() => Promise.reject(broken))
        ).pipe(Effect.provide(GlobalDatabase.layer(d1)))
      )
    );
    expect(error).toMatchObject({
      _tag: "GlobalDatabaseFailed",
      cause: broken,
    });
  });
});

describe("Vaults", () => {
  const namespace = (answer: (name: string) => Promise<number>) =>
    ({
      getByName: (name: string) => ({
        appliedMigrations: () => answer(name),
      }),
    }) as unknown as Env["USER_VAULT"];

  test("calls the vault named by the user ID", async () => {
    const applied = await Effect.runPromise(
      Vaults.use((vaults) =>
        vaults.call("user1", (vault) => vault.appliedMigrations())
      ).pipe(
        Effect.provide(
          Vaults.layer(namespace((name) => Promise.resolve(name.length)))
        )
      )
    );
    expect(applied).toBe(5);
  });

  test("fails with VaultCallFailed, naming the vault", async () => {
    const gone = new Error("Durable Object reset");
    const error = failureOf(
      await Effect.runPromiseExit(
        Vaults.use((vaults) =>
          vaults.call("user1", (vault) => vault.appliedMigrations())
        ).pipe(
          Effect.provide(Vaults.layer(namespace(() => Promise.reject(gone))))
        )
      )
    );
    expect(error).toBeInstanceOf(VaultCallFailed);
    expect(error).toMatchObject({ cause: gone, userId: "user1" });
  });
});

describe("bindingsLayer", () => {
  test("provides every binding from one env", async () => {
    const env = {
      BUCKET: {} as R2Bucket,
      GLOBAL_DB: fakeD1(migratedGlobalDb()) as unknown as D1Database,
      USER_VAULT: {
        getByName: () => ({ appliedMigrations: () => Promise.resolve(3) }),
      } as unknown as Env["USER_VAULT"],
    };
    const answer = await runWithBindings(
      env,
      Effect.gen(function* () {
        const files = yield* FilesBucket;
        const vaults = yield* Vaults;
        const ai = yield* WorkersAi;
        const applied = yield* vaults.call("u", (vault) =>
          vault.appliedMigrations()
        );
        // No AI binding: the call says so instead of throwing.
        const missing = yield* Effect.flip(
          ai.run({ functionId: "t", input: {}, model: "m" })
        );
        return { applied, bucket: files.bucket, missing: missing._tag };
      })
    );
    expect(answer).toEqual({
      applied: 3,
      bucket: env.BUCKET,
      missing: "WorkersAiMissing",
    });
  });

  test("a fake swaps in with Layer.succeed", async () => {
    const fake = Layer.succeed(Vaults, {
      call: (_userId, run) =>
        Effect.promise(async () =>
          run({ appliedMigrations: async () => 42 } as never)
        ),
      stub: () => ({}) as never,
    });
    const applied = await Effect.runPromise(
      Vaults.use((vaults) =>
        vaults.call("u", (vault) => vault.appliedMigrations())
      ).pipe(Effect.provide(fake))
    );
    expect(applied).toBe(42);
    expect(bindingsLayer).toBeFunction();
  });
});

describe("runThrowingCause", () => {
  test("rejects with the binding's own error, as code off Effect expects", async () => {
    const gone = new Error("Durable Object reset");
    const namespace = {
      getByName: () => ({ appliedMigrations: () => Promise.reject(gone) }),
    } as unknown as Env["USER_VAULT"];
    await expect(
      runThrowingCause(
        Vaults.layer(namespace),
        Vaults.use((vaults) =>
          vaults.call("u", (vault) => vault.appliedMigrations())
        )
      )
    ).rejects.toBe(gone);
  });
});

describe("Queues", () => {
  test("sends a batch on the named queue", async () => {
    const sent: unknown[] = [];
    const queue = {
      sendBatch: (messages: unknown[]) => {
        sent.push(...messages);
        return Promise.resolve();
      },
    } as unknown as Queue<unknown>;
    await Effect.runPromise(
      Queues.use((queues) =>
        queues.sendBatch("SWEEPS", [{ body: { n: 1 } }])
      ).pipe(Effect.provide(Queues.layer({ SWEEPS: queue })))
    );
    expect(sent).toEqual([{ body: { n: 1 } }]);
  });

  test("an unbound queue fails as `<queue>_queue_missing`", async () => {
    await expect(
      runThrowingCause(
        Queues.layer({}),
        Queues.use((queues) => queues.sendBatch("AI_BACKFILL", []))
      )
    ).rejects.toThrow("ai_backfill_queue_missing");
  });
});

describe("VectorIndexes", () => {
  test("finds each shard's binding by name", async () => {
    const shard0 = {} as Vectorize;
    const found = await Effect.runPromise(
      VectorIndexes.use((indexes) =>
        Effect.succeed([indexes.forShard(0), indexes.forShard(7)])
      ).pipe(Effect.provide(VectorIndexes.layer({ CARD_VECTORS_0: shard0 })))
    );
    expect(found).toEqual([shard0, undefined]);
  });
});

describe("callVault and queryGlobal", () => {
  test("call the named vault and query D1 as Promises", async () => {
    const names: string[] = [];
    const env = {
      GLOBAL_DB: fakeD1(migratedGlobalDb()) as unknown as D1Database,
      USER_VAULT: {
        getByName: (name: string) => {
          names.push(name);
          return { appliedMigrations: () => Promise.resolve(9) };
        },
      } as unknown as Env["USER_VAULT"],
    };
    expect(
      await callVault(env, "user9", (vault) => vault.appliedMigrations())
    ).toBe(9);
    expect(names).toEqual(["user9"]);
    expect(
      await queryGlobal(env, (_, d1) =>
        d1.prepare("SELECT 1 AS one").first<{ one: number }>()
      )
    ).toEqual({ one: 1 });
  });

  test("reject with D1's own error", async () => {
    const broken = new Error("D1_ERROR: busy");
    const env = {
      GLOBAL_DB: fakeD1(migratedGlobalDb()) as unknown as D1Database,
    };
    await expect(queryGlobal(env, () => Promise.reject(broken))).rejects.toBe(
      broken
    );
  });
});
