import type { PublicApiOperationId } from "@teak/api/contract";
import type { V1Input, V1Result } from "@teak/api/operations";
import { Effect, Layer, ManagedRuntime } from "effect";
import { FetchHttpClient, type HttpClient } from "effect/http";
import { AppApi } from "./appApiSession";
import type { V1Failure } from "./v1Errors";

export {
  failedFunctionOf,
  isRefusedWith,
  refusalOf,
  V1Failed,
  type V1Failure,
  V1Refusal,
} from "./v1Errors";

/**
 * The web app's one way to the backend: a public API (`/v1`) operation by
 * its ID (`packages/shared/publicApiContract.ts`), sent through the typed
 * client made from the API's contract (`@teak/api/client`, Effect's
 * `HttpApiClient`), typed for screens from the same schemas
 * (`packages/api/src/operations.ts`) and signed in with the AuthKit
 * session.
 *
 * `v1(operationId, input)` is the call as an Effect on the `AppApi`
 * service; it fails with typed errors screens tell apart with `catchTag`:
 * `V1Refusal` (the API refused, with its `code`) or `V1Failed` (no usable
 * answer). `appCall` is the same with the app's own `AppApi` and tracing.
 */

export {
  AppApi,
  appAccessToken,
  renewAppSession,
  setAppApiSessionRejectedHandler,
  setAppApiTokenSource,
  setWorkerTransport,
  type TokenSource,
  type WorkerTransport,
} from "./appApiSession";

/**
 * `AppApi` from the client made from the API's contract, loaded on its own
 * (`appApiClient.ts`): the contract's schemas and Effect's `HttpApiClient`
 * stay out of the page's first load. The first call loads it, and the
 * browser entry warms it once the page is idle (`firstLoad.ts`).
 */
const appApiLayer = Layer.unwrap(
  Effect.promise(() => import("./appApiClient")).pipe(
    Effect.map((loaded) => loaded.appApiLayer)
  )
);

/** One `/v1` operation as the signed-in person, as an Effect. */
export const v1 = <Id extends PublicApiOperationId>(
  operationId: Id,
  input: V1Input<Id>
): Effect.Effect<V1Result<Id>, V1Failure, AppApi> =>
  AppApi.use((api) => api.call(operationId, input));

/** What exports the app's spans, when the browser traces (see `traceAppApi`). */
type TracingLayer = Layer.Layer<never, never, HttpClient.HttpClient>;

let tracing: Effect.Effect<TracingLayer> | undefined;

/**
 * Exports the runtime's spans (`v1 <operation>` and anything run in it) and
 * carries each sampled trace on to the API in `traceparent`. Called once by
 * the browser's telemetry entry before the first call, with the exporter
 * loaded on its own (`lib/clientTracing.ts`); a load that fails traces
 * nothing.
 */
export const traceAppApi = (load: Effect.Effect<TracingLayer, unknown>) => {
  tracing ??= load.pipe(Effect.orElseSucceed(() => Layer.empty));
};

const tracingLayer = Layer.unwrap(
  Effect.suspend(() => tracing ?? Effect.succeed(Layer.empty as TracingLayer))
).pipe(Layer.provide(FetchHttpClient.layer));

export const appRuntime = ManagedRuntime.make(
  Layer.mergeAll(appApiLayer, tracingLayer)
);

/**
 * One `/v1` operation as the signed-in person, as an Effect on the app's
 * runtime (its `AppApi` and tracing): what the app store's reads and writes
 * run.
 */
export const appCall = <Id extends PublicApiOperationId>(
  operationId: Id,
  input: V1Input<Id>
): Effect.Effect<V1Result<Id>, V1Failure> =>
  appRuntime.contextEffect.pipe(
    Effect.flatMap((context) => Effect.provide(v1(operationId, input), context))
  );
