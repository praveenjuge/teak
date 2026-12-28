import { describe, expect, it } from "@teak/shared/testing/effectTest";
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
  R2ReadFailed,
  runThrowingCause,
  VaultCallFailed,
  Vaults,
  VectorIndexes,
} from ".";
import { asGlobalFailure } from "./globalDatabase";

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
      return failure
        ? Effect.promise(() => Promise.reject(failure))
        : Effect.promise(() => Promise.resolve(answer));
    };
    return {
      keys,
      bucket: {
        get: (key: string) => {
          keys.push(key);
          return Effect.runPromise(reads());
        },
        head: (key: string) => {
          keys.push(key);
          return Effect.runPromise(reads());
        },
      } as unknown as R2Bucket,
    };
  };

  it.live("retries a transient read error, then answers", () =>
    Effect.gen(function* () {
      const fake = bucketFailing([transient(), transient()], { key: "a" });
      const object = yield* FilesBucket.use((files) => files.get("a")).pipe(
        Effect.provide(FilesBucket.layer(fake.bucket))
      );
      expect(object).toEqual({ key: "a" } as unknown as R2ObjectBody);
      expect(fake.keys).toEqual(["a", "a", "a"]);
    })
  );

  it.live(
    "fails with R2ReadFailed, keeping the cause, on any other error",
    () =>
      Effect.gen(function* () {
        const denied = new Error("head: Unauthorized (10002)");
        const fake = bucketFailing([denied], null);
        const error = failureOf(
          yield* Effect.exit(
            FilesBucket.use((files) => files.head("b")).pipe(
              Effect.provide(FilesBucket.layer(fake.bucket))
            )
          )
        );
        expect(error).toBeInstanceOf(R2ReadFailed);
        expect(error).toMatchObject({ cause: denied, key: "b" });
        expect(fake.keys).toEqual(["b"]);
      })
  );
});

describe("GlobalDatabase", () => {
  it.live("queries D1 through Effect SQL", () =>
    Effect.gen(function* () {
      const d1 = fakeD1(migratedGlobalDb()) as unknown as D1Database;
      const counted = yield* GlobalDatabase.use(
        ({ sql }) => sql`SELECT count(*) AS users FROM users`
      ).pipe(Effect.provide(GlobalDatabase.layer(d1)));
      expect(counted).toEqual([{ users: 0 }]);
    })
  );

  it.live(
    "asGlobalFailure fails with GlobalDatabaseFailed, keeping the cause",
    () =>
      Effect.gen(function* () {
        const d1 = fakeD1(migratedGlobalDb()) as unknown as D1Database;
        const error = failureOf(
          yield* Effect.exit(
            GlobalDatabase.use(({ sql }) =>
              asGlobalFailure(sql`SELECT * FROM no_such_table`)
            ).pipe(Effect.provide(GlobalDatabase.layer(d1)))
          )
        );
        expect(error).toMatchObject({
          _tag: "GlobalDatabaseFailed",
        });
      })
  );
});

describe("Vaults", () => {
  const namespace = (answer: (name: string) => Promise<number>) =>
    ({
      getByName: (name: string) => ({
        appliedMigrations: () => answer(name),
      }),
    }) as unknown as Env["USER_VAULT"];

  it.live("calls the vault named by the user ID", () =>
    Effect.gen(function* () {
      const applied = yield* Vaults.use((vaults) =>
        vaults.call("user1", (vault) => vault.appliedMigrations())
      ).pipe(
        Effect.provide(
          Vaults.layer(namespace((name) => Promise.resolve(name.length)))
        )
      );
      expect(applied).toBe(5);
    })
  );

  it.live("fails with VaultCallFailed, naming the vault", () =>
    Effect.gen(function* () {
      const gone = new Error("Durable Object reset");
      const error = failureOf(
        yield* Effect.exit(
          Vaults.use((vaults) =>
            vaults.call("user1", (vault) => vault.appliedMigrations())
          ).pipe(
            Effect.provide(Vaults.layer(namespace(() => Promise.reject(gone))))
          )
        )
      );
      expect(error).toBeInstanceOf(VaultCallFailed);
      expect(error).toMatchObject({ cause: gone, userId: "user1" });
    })
  );
});

describe("bindingsLayer", () => {
  it.live("provides every binding from one env", () =>
    Effect.gen(function* () {
      const env = {
        BUCKET: {} as R2Bucket,
        GLOBAL_DB: fakeD1(migratedGlobalDb()) as unknown as D1Database,
        USER_VAULT: {
          getByName: () => ({ appliedMigrations: () => Promise.resolve(3) }),
        } as unknown as Env["USER_VAULT"],
      };
      const answer = yield* Effect.gen(function* () {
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
      }).pipe(Effect.provide(bindingsLayer(env)));
      expect(answer).toEqual({
        applied: 3,
        bucket: env.BUCKET,
        missing: "WorkersAiMissing",
      });
    })
  );

  it.live("a fake swaps in with Layer.succeed", () =>
    Effect.gen(function* () {
      const fake = Layer.succeed(Vaults, {
        call: (_userId, run) =>
          Effect.promise(() =>
            Promise.resolve(
              run({ appliedMigrations: () => Promise.resolve(42) } as never)
            )
          ),
        stub: () => ({}) as never,
      });
      const applied = yield* Vaults.use((vaults) =>
        vaults.call("u", (vault) => vault.appliedMigrations())
      ).pipe(Effect.provide(fake));
      expect(applied).toBe(42);
      expect(bindingsLayer).toBeFunction();
    })
  );
});

describe("runThrowingCause", () => {
  it.live(
    "rejects with the binding's own error, as code off Effect expects",
    () =>
      Effect.gen(function* () {
        const gone = new Error("Durable Object reset");
        const namespace = {
          getByName: () => ({ appliedMigrations: () => Promise.reject(gone) }),
        } as unknown as Env["USER_VAULT"];
        yield* Effect.promise(() =>
          expect(
            runThrowingCause(
              Vaults.layer(namespace),
              Vaults.use((vaults) =>
                vaults.call("u", (vault) => vault.appliedMigrations())
              )
            )
          ).rejects.toBe(gone)
        );
      })
  );
});

describe("Queues", () => {
  it.live("sends a batch on the named queue", () =>
    Effect.gen(function* () {
      const sent: unknown[] = [];
      const queue = {
        sendBatch: (messages: unknown[]) => {
          sent.push(...messages);
          return Promise.resolve();
        },
      } as unknown as Queue<unknown>;
      yield* Queues.use((queues) =>
        queues.sendBatch("R2_EVENTS", [{ body: { n: 1 } }])
      ).pipe(Effect.provide(Queues.layer({ R2_EVENTS: queue })));
      expect(sent).toEqual([{ body: { n: 1 } }]);
    })
  );

  it.live("an unbound queue fails as `<queue>_queue_missing`", () =>
    Effect.gen(function* () {
      yield* Effect.promise(() =>
        expect(
          runThrowingCause(
            Queues.layer({}),
            Queues.use((queues) => queues.sendBatch("R2_EVENTS", []))
          )
        ).rejects.toThrow("r2_events_queue_missing")
      );
    })
  );
});

describe("VectorIndexes", () => {
  it.live("finds each shard's binding by name", () =>
    Effect.gen(function* () {
      const shard0 = {} as Vectorize;
      const found = yield* VectorIndexes.use((indexes) =>
        Effect.succeed([indexes.forShard(0), indexes.forShard(7)])
      ).pipe(Effect.provide(VectorIndexes.layer({ CARD_VECTORS_0: shard0 })));
      expect(found).toEqual([shard0, undefined]);
    })
  );
});

describe("callVault", () => {
  it.live("calls the named vault as a Promise", () =>
    Effect.gen(function* () {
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
        yield* Effect.promise(() =>
          callVault(env, "user9", (vault) => vault.appliedMigrations())
        )
      ).toBe(9);
      expect(names).toEqual(["user9"]);
    })
  );
});
