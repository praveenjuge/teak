import { SqliteClient } from "@effect/sql-sqlite-do";
import { drizzle } from "drizzle-orm/durable-sqlite";
import {
  Cause,
  Context,
  Effect,
  Exit,
  Layer,
  Schema,
  Scope,
  Semaphore,
} from "effect";
import { Reactivity } from "effect/reactivity";
import type { SqlClient } from "effect/sql";
import type { TeakConfig } from "../../services/config";
import { globalHandle } from "../../services/globalDatabase";
import { observabilityLayer } from "../../services/observability";
import type { Env } from "../env";
import type { VaultDb } from "../reads/context";
import type { WriteStores } from "../writes/run";
import { BackupBucket } from "./backupBucket";
import * as schema from "./schema";

// The vault Durable Object's own state as Effect services: its SQLite (raw
// SQL and Drizzle), transactions, alarm, point-in-time recovery bookmarks
// and input gate. `UserVault` builds one runtime from `vaultLayer` when it
// wakes and runs every RPC method on it; tests build the layer over a fake
// state (`fakeState` in src/backend/test/storage.ts).

/** A call on the vault's own storage threw or rejected. */
export class VaultStorageFailed extends Schema.TaggedError<VaultStorageFailed>()(
  "VaultStorageFailed",
  { cause: Schema.Defect(), op: Schema.String }
) {}

export type VaultDrizzle = ReturnType<typeof drizzle<typeof schema>>;

type SqlValue = ArrayBuffer | string | number | null;

export interface VaultStorageShape {
  /** The alarm's time, or null when none is set. */
  readonly alarm: Effect.Effect<number | null, VaultStorageFailed>;
  /** The point-in-time recovery bookmark for now, or for `at`. */
  readonly bookmark: (at?: number) => Effect.Effect<string, VaultStorageFailed>;
  /** Drizzle over the vault's SQLite, for code that isn't on Effect yet. */
  readonly db: VaultDrizzle;
  /**
   * `effect` with the input gate closed (`blockConcurrencyWhile`): nothing
   * else runs in the vault until it ends. A failure still resets the object,
   * as a throw from `blockConcurrencyWhile` always has.
   */
  readonly exclusively: <A, E, R>(
    effect: Effect.Effect<A, E, R>
  ) => Effect.Effect<A, E, R>;
  /** Runs `query` for its effect. */
  readonly exec: (
    query: string,
    ...bindings: SqlValue[]
  ) => Effect.Effect<void, VaultStorageFailed>;
  /** Ends the object, so it starts again on its next call. */
  readonly restart: (reason: string) => Effect.Effect<void>;
  /** Restores to `bookmark` when the object next starts; the undo bookmark. */
  readonly restoreOnRestart: (
    bookmark: string
  ) => Effect.Effect<string, VaultStorageFailed>;
  /** Every row `query` answers. */
  readonly rows: <T extends Record<string, SqlStorageValue>>(
    query: string,
    ...bindings: SqlValue[]
  ) => Effect.Effect<T[], VaultStorageFailed>;
  readonly setAlarm: (at: number) => Effect.Effect<void, VaultStorageFailed>;
  /** The raw SQL cursor, for code that isn't on Effect yet. */
  readonly sql: SqlStorage;
  /** Effect SQL over the vault's SQLite (`vaultSqlClient`). */
  readonly sqlClient: VaultSqlClient;
  /** The stores a write or a background job runs against. */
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
  Effect.tryPromise({
    // A fake state answers some calls synchronously.
    try: () => Promise.resolve().then(run),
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
    }).pipe(
      Effect.provide(Reactivity.layer),
      // Nothing in the client needs closing: it lives as long as the object.
      Scope.provide(Scope.makeUnsafe())
    )
  );

/** The vault's own storage. */
export class VaultStorage extends Context.Service<
  VaultStorage,
  VaultStorageShape
>()("teak/backend/vault/VaultStorage") {
  static readonly make = (
    state: DurableObjectState,
    globalDb: D1Database
  ): VaultStorageShape => {
    const { storage } = state;
    const db = drizzle(storage, { schema });
    const sqlClient = vaultSqlClient(storage);
    const vault = Object.assign(db, { sql: sqlClient }) as unknown as VaultDb;
    const stores = (): WriteStores => ({
      global: globalHandle(globalDb),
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
      db,
      exclusively: <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        Effect.gen(function* () {
          const context = yield* Effect.context<R>();
          let exit: Exit.Exit<A, E> | undefined;
          const rejected = yield* Effect.promise(() =>
            state
              .blockConcurrencyWhile(async () => {
                exit = await Effect.runPromiseExitWith(context)(effect);
                if (Exit.isFailure(exit)) {
                  throw Cause.squash(exit.cause);
                }
              })
              .then(
                () => undefined,
                (error: unknown) => error
              )
          );
          return yield* exit ?? Effect.die(rejected);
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

  /** The vault's storage, from the object's state and the request's D1. */
  static readonly layer = (state: DurableObjectState, globalDb: D1Database) =>
    Layer.sync(VaultStorage, () => VaultStorage.make(state, globalDb));
}

/** The `env` the vault was started with, for code that isn't on Effect yet. */
export class VaultEnv extends Context.Service<VaultEnv, Env>()(
  "teak/backend/vault/VaultEnv"
) {
  static readonly layer = (env: Env) => Layer.succeed(VaultEnv, env);
}

/**
 * Backup uploads in flight. The account deletion's last stage deletes the
 * account's backups, so it waits for them (`settled`): none lands after it.
 */
export class BackupUploads extends Context.Service<
  BackupUploads,
  {
    /** Runs `effect` as an upload the deletion waits for. */
    readonly upload: <A, E, R>(
      effect: Effect.Effect<A, E, R>
    ) => Effect.Effect<A, E, R>;
    /** Done once no upload is in flight. */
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

/** What every vault program runs with. */
export type VaultServices =
  | TeakConfig
  | BackupBucket
  | BackupUploads
  | VaultEnv
  | VaultStorage;

/** The vault's services, built once when the object wakes. */
export const vaultLayer = (
  state: DurableObjectState,
  env: Env
): Layer.Layer<VaultServices> =>
  Layer.mergeAll(
    // Config, the Workers Logs logger, spans and error reports, as every
    // Worker run gets them; a report outlives the call through `waitUntil`.
    observabilityLayer(env, (promise) => state.waitUntil(promise)),
    BackupBucket.layer(env.VAULT_BACKUPS),
    BackupUploads.layer,
    VaultStorage.layer(state, env.GLOBAL_DB),
    VaultEnv.layer(env)
  );
