import { Effect, Layer } from "effect";
import { WorkersAi } from "../ai/workersAi";
import type { Env } from "../backend/env";
import { FilesBucket } from "./filesBucket";
import { GlobalDatabase } from "./globalDatabase";
import { Queues, type QueuesEnv } from "./queues";
import { Vaults } from "./vaults";
import { VectorIndexes } from "./vectorIndexes";

export { WorkersAi } from "../ai/workersAi";
export { FilesBucket, R2ReadFailed } from "./filesBucket";
export { GlobalDatabase, GlobalDatabaseFailed } from "./globalDatabase";
export { type QueueName, QueueSendFailed, Queues } from "./queues";
export { VaultCallFailed, type VaultStub, Vaults } from "./vaults";
export { VectorIndexes } from "./vectorIndexes";

// Effect services for the Worker's Cloudflare bindings. Cloudflare hands a
// Worker its `env` per request, so each layer is built from the request's
// `env`; tests provide fakes with `Layer.succeed(Service, ...)` instead.
// Code that isn't on Effect yet keeps using the bindings directly.

/** Every binding service. */
export type Bindings =
  | FilesBucket
  | GlobalDatabase
  | Queues
  | VectorIndexes
  | Vaults
  | WorkersAi;

export type BindingsEnv = Pick<Env, "BUCKET" | "GLOBAL_DB" | "USER_VAULT"> &
  QueuesEnv &
  Parameters<typeof WorkersAi.layer>[0];

/** Every binding service, from one request's `env`. */
export const bindingsLayer = (env: BindingsEnv): Layer.Layer<Bindings> =>
  Layer.mergeAll(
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
      Effect.provide(layer)
    )
  );

/** Runs `effect` with the binding services from `env`, as a Promise. */
export const runWithBindings = <A, E>(
  env: BindingsEnv,
  effect: Effect.Effect<A, E, Bindings>
): Promise<A> => Effect.runPromise(Effect.provide(effect, bindingsLayer(env)));
