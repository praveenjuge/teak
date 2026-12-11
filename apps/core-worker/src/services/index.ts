import { Effect, Layer } from "effect";
import { WorkersAi } from "../ai/workersAi";
import type { Env } from "../backend/env";
import type { GlobalDb } from "../backend/reads/context";
import type { TeakConfig } from "./config";
import { Containers, type ContainersEnv } from "./containers";
import { FilesBucket } from "./filesBucket";
import { GlobalDatabase, type GlobalDrizzle } from "./globalDatabase";
import { baseObservabilityLayer, observabilityLayer } from "./observability";
import { Queues, type QueuesEnv } from "./queues";
import { type VaultStub, Vaults } from "./vaults";
import { VectorIndexes } from "./vectorIndexes";

export { WorkersAi } from "../ai/workersAi";
export { readSetting, settings, TeakConfig } from "./config";
export { type ContainerHost, Containers } from "./containers";
export { reportError, withReportAttributes } from "./errorReporting";
export { FilesBucket, R2ReadFailed } from "./filesBucket";
export { GlobalDatabase, GlobalDatabaseFailed } from "./globalDatabase";
export { log } from "./logging";
export {
  baseObservabilityLayer,
  observabilityLayer,
} from "./observability";
export { type QueueName, QueueSendFailed, Queues } from "./queues";
export { VaultCallFailed, type VaultStub, Vaults } from "./vaults";
export { VectorIndexes } from "./vectorIndexes";

// Effect services for the Worker's Cloudflare bindings. Cloudflare hands a
// Worker its `env` per request, so each layer is built from the request's
// `env`; tests provide fakes with `Layer.succeed(Service, ...)` instead.
// Code that isn't on Effect yet keeps using the bindings directly.

/** Every binding service. */
export type Bindings =
  | Containers
  | FilesBucket
  | GlobalDatabase
  | Queues
  | VectorIndexes
  | Vaults
  | WorkersAi;

export type BindingsEnv = Pick<Env, "BUCKET" | "GLOBAL_DB" | "USER_VAULT"> &
  QueuesEnv &
  ContainersEnv &
  Parameters<typeof WorkersAi.layer>[0];

/**
 * Every binding service, from one request's `env`, with the logger, tracer,
 * config and error reporter (`observabilityLayer`).
 */
export const bindingsLayer = (
  env: BindingsEnv
): Layer.Layer<Bindings | TeakConfig> =>
  Layer.mergeAll(
    observabilityLayer(env),
    Containers.layer(env),
    FilesBucket.layer(env.BUCKET),
    GlobalDatabase.layer(env.GLOBAL_DB),
    Queues.layer(env),
    VectorIndexes.layer(env),
    Vaults.layer(env.USER_VAULT),
    WorkersAi.layer(env)
  );

/**
 * Runs `effect` with `layer` as a Promise for code that isn't on Effect yet:
 * a binding failure rejects with its cause, as the binding threw it.
 */
export const runThrowingCause = <A, E extends { readonly cause: unknown }, R>(
  layer: Layer.Layer<R>,
  effect: Effect.Effect<A, E, R>
): Promise<A> =>
  Effect.runPromise(
    effect.pipe(
      Effect.mapError((failed) => failed.cause),
      Effect.provide(Layer.merge(layer, baseObservabilityLayer))
    )
  );

/**
 * `run` against the account's vault (`Vaults.call`), as a Promise that
 * rejects as the vault threw.
 */
export const callVault = <T>(
  env: Pick<Env, "USER_VAULT">,
  userId: string,
  run: (vault: VaultStub) => PromiseLike<T> | T
): Promise<T> =>
  runThrowingCause(
    Vaults.layer(env.USER_VAULT),
    Vaults.use((vaults) => vaults.call(userId, run))
  );

/**
 * `run` against the global database (`GlobalDatabase.query`), as a Promise
 * that rejects as D1 threw.
 */
export const queryGlobal = <T>(
  env: Pick<Env, "GLOBAL_DB">,
  run: (db: GlobalDb, d1: D1Database) => PromiseLike<T> | T
): Promise<T> =>
  runThrowingCause(
    GlobalDatabase.layer(env.GLOBAL_DB),
    GlobalDatabase.use((global) => global.query(run))
  );

/**
 * Drizzle over `GLOBAL_DB` (`GlobalDatabase`'s `db`), for code off Effect
 * that runs several queries, such as a batch loop.
 */
export const globalDb = (env: Pick<Env, "GLOBAL_DB">): GlobalDrizzle =>
  GlobalDatabase.make(env.GLOBAL_DB).db;

/** Runs `effect` with the binding services from `env`, as a Promise. */
export const runWithBindings = <A, E>(
  env: BindingsEnv,
  effect: Effect.Effect<A, E, Bindings | TeakConfig>
): Promise<A> => Effect.runPromise(Effect.provide(effect, bindingsLayer(env)));
