import { SqliteClient } from "@effect/sql-sqlite-do";
import {
  Cause,
  Context,
  Effect,
  Exit,
  Layer,
  References,
  Result,
  Schema,
  Scope,
  Semaphore,
} from "effect";
import { Reactivity } from "effect/reactivity";
import type { SqlClient } from "effect/sql";
import { tryCall } from "../../boundary/call";
import type { TeakConfig } from "../../services/config";
import type { CryptoServices } from "../../services/crypto";
import { globalHandle } from "../../services/globalDatabase";
import { observabilityLayer } from "../../services/observability";
import { liveCards, liveCounts } from "../cards/v1/liveCards";
import type { Env } from "../env";
import type { VaultDb } from "../reads/context";
import { makeVaultReadCache } from "../search/readCache";
import type { WriteStores } from "../writes/run";
import { BackupBucket } from "./backupBucket";
import { liveFeed } from "./live";

// The vault Durable Object's own state as Effect services: its SQLite (raw
// SQL and Effect SQL), transactions, alarm, point-in-time recovery bookmarks
// and input gate. `UserVault` builds one runtime from `vaultLayer` when it
// wakes and runs every RPC method on it; tests build the layer over a fake
// state (`fakeState` in src/backend/test/storage.ts).

export class VaultStorageFailed extends Schema.TaggedError<VaultStorageFailed>()(
  "VaultStorageFailed",
  { cause: Schema.Defect(), op: Schema.String }
) {}

type SqlValue = ArrayBuffer | string | number | null;

export interface VaultStorageShape {
  readonly alarm: Effect.Effect<number | null, VaultStorageFailed>;
  readonly bookmark: (at?: number) => Effect.Effect<string, VaultStorageFailed>;
  readonly exclusively: <A, E, R>(
    effect: Effect.Effect<A, E, R>
  ) => Effect.Effect<A, E, R>;
  readonly exec: (
    query: string,
    ...bindings: SqlValue[]
  ) => Effect.Effect<void, VaultStorageFailed>;
  readonly restart: (reason: string) => Effect.Effect<void>;
  readonly restoreOnRestart: (
    bookmark: string
  ) => Effect.Effect<string, VaultStorageFailed>;
  readonly rows: <T extends Record<string, SqlStorageValue>>(
    query: string,
    ...bindings: SqlValue[]
  ) => Effect.Effect<T[], VaultStorageFailed>;
  readonly setAlarm: (at: number) => Effect.Effect<void, VaultStorageFailed>;
  readonly sql: SqlStorage;
  /** Effect SQL over the vault's SQLite (`vaultSqlClient`). */
  readonly sqlClient: VaultSqlClient;
  readonly stores: () => WriteStores;
  /**
   * `run` in one SQLite transaction (`transactionSync`): a throw rolls its
   * writes back and fails with `VaultStorageFailed`.
   */
  readonly transaction: <A>(
    run: () => A
  ) => Effect.Effect<A, VaultStorageFailed>;
}

const attempt = <A>(op: string, run: () => A | PromiseLike<A>) =>
  tryCall({
    try: run,
    catch: (cause) => new VaultStorageFailed({ cause, op }),
  });

const attemptSync = <A>(op: string, run: () => A) =>
  Effect.try({
    try: run,
    catch: (cause) => new VaultStorageFailed({ cause, op }),
  });

/** Effect SQL over the vault's SQLite, as a `SqlClient` too. */
export type VaultSqlClient = SqliteClient.SqliteClient & SqlClient.SqlClient;

/**
 * Effect SQL over a Durable Object's SQLite. Rows keep their SQL column
 * names; `withTransaction` runs on the storage's own transactions.
 */
export const vaultSqlClient = (storage: DurableObjectStorage): VaultSqlClient =>
  Effect.runSync(
    SqliteClient.make({
      // The generated Worker types and @cloudflare/workers-types differ only
      // in cursor methods the client doesn't call.
      storage: storage as unknown as NonNullable<
        SqliteClient.SqliteClientConfig["storage"]
      >,
    }).pipe(Effect.provide(Reactivity.layer), Scope.provide(Scope.makeUnsafe()))
  );

export class VaultStorage extends Context.Service<
  VaultStorage,
  VaultStorageShape
>()("teak/backend/vault/VaultStorage") {
  static readonly make = (
    state: DurableObjectState,
    env: Env
  ): VaultStorageShape => {
    const { storage } = state;
    const sqlClient = vaultSqlClient(storage);
    const readCache = makeVaultReadCache();
    const vault: VaultDb = {
      sql: sqlClient,
      changed: (table, id) => {
        readCache.written(table);
        live.note(table, id);
      },
      readCache,
    };
    const live = liveFeed(state, {
      cards: liveCards({ env, vault }),
      counts: liveCounts({ vault }),
    });
    const stores = (): WriteStores => ({
      global: globalHandle(env.GLOBAL_DB),
      transactionSync: (fn) => storage.transactionSync(fn),
      vault,
    });
    return VaultStorage.of({
      alarm: attempt("getAlarm", () => storage.getAlarm()),
      bookmark: (at) =>
        attempt("bookmark", () =>
          at === undefined
            ? storage.getCurrentBookmark()
            : storage.getBookmarkForTime(at)
        ),
      exclusively: <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        Effect.gen(function* () {
          const context = yield* Effect.context<R>();
          let exit: Exit.Exit<A, E> | undefined;
          const gate = yield* Effect.result(
            Effect.tryPromise(() =>
              state.blockConcurrencyWhile(() =>
                Effect.runPromiseWith(context)(
                  Effect.exit(effect).pipe(
                    Effect.flatMap((outcome) => {
                      exit = outcome;
                      return Exit.isFailure(outcome)
                        ? Effect.die(Cause.squash(outcome.cause))
                        : Effect.void;
                    })
                  )
                )
              )
            )
          );
          if (exit) {
            return yield* exit;
          }
          return yield* Effect.die(
            Result.isFailure(gate)
              ? gate.failure.cause
              : new Error("vault_gate_did_not_run")
          );
        }),
      exec: (query, ...bindings) =>
        attemptSync("exec", () => {
          storage.sql.exec(query, ...bindings);
        }),
      restart: (reason) => Effect.sync(() => state.abort(reason)),
      restoreOnRestart: (bookmark) =>
        attempt("onNextSessionRestoreBookmark", () =>
          storage.onNextSessionRestoreBookmark(bookmark)
        ),
      rows: <T extends Record<string, SqlStorageValue>>(
        query: string,
        ...bindings: SqlValue[]
      ) =>
        attemptSync("exec", () =>
          storage.sql.exec<T>(query, ...bindings).toArray()
        ),
      setAlarm: (at) => attempt("setAlarm", () => storage.setAlarm(at)),
      sql: storage.sql,
      sqlClient,
      stores,
      transaction: (run) =>
        attemptSync("transactionSync", () => storage.transactionSync(run)),
    });
  };

  static readonly layer = (state: DurableObjectState, env: Env) =>
    Layer.sync(VaultStorage, () => VaultStorage.make(state, env));
}

export class VaultEnv extends Context.Service<VaultEnv, Env>()(
  "teak/backend/vault/VaultEnv"
) {
  static readonly layer = (env: Env) => Layer.succeed(VaultEnv, env);
}

export class BackupUploads extends Context.Service<
  BackupUploads,
  {
    readonly upload: <A, E, R>(
      effect: Effect.Effect<A, E, R>
    ) => Effect.Effect<A, E, R>;
    readonly settled: Effect.Effect<void>;
  }
>()("teak/backend/vault/BackupUploads") {
  static readonly layer = Layer.sync(BackupUploads, () => {
    const uploading = Semaphore.makeUnsafe(1);
    return BackupUploads.of({
      settled: uploading.withPermit(Effect.void),
      upload: (effect) => uploading.withPermit(effect),
    });
  });
}

export type VaultServices =
  | TeakConfig
  | CryptoServices
  | BackupBucket
  | BackupUploads
  | VaultEnv
  | VaultStorage;

export const vaultLayer = (
  state: DurableObjectState,
  env: Env
): Layer.Layer<VaultServices> =>
  Layer.mergeAll(
    // Config, the Workers Logs logger, spans and error reports, as every
    // Worker run gets them; a report outlives the call through `waitUntil`.
    // Built once per wake, so each call samples its tracing (`sampleRun`).
    observabilityLayer(env, (promise) => state.waitUntil(promise), "per-call"),
    BackupBucket.layer(env.VAULT_BACKUPS),
    BackupUploads.layer,
    VaultStorage.layer(state, env),
    // Statements that wait for nothing run without handing over to another
    // request, so a read sees the vault at one moment.
    Layer.succeed(References.PreventSchedulerYield, true),
    VaultEnv.layer(env)
  );
