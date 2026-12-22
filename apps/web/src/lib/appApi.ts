import type { PublicApiOperationId } from "@teak/api/contract";
import type { V1Input, V1Result } from "@teak/api/operations";
import { Cause, Effect, Exit, Layer, ManagedRuntime, Option } from "effect";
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
 * answer). `callV1` runs it on the app's `ManagedRuntime` for Promise code
 * (TanStack Query, event handlers), rejecting with the same errors.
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

export interface CallOptions {
  signal?: AbortSignal;
}

/** Why a call stopped: the signal's own reason (a `TimeoutError` from
 * `AbortSignal.timeout`), else an `AbortError`. */
const stopped = (signal: AbortSignal | undefined): unknown =>
  signal?.aborted && signal.reason !== undefined
    ? signal.reason
    : new DOMException("The operation was aborted.", "AbortError");

/**
 * Runs a `/v1` Effect on the app's runtime for Promise code. It rejects
 * with the typed error it failed with, or an `AbortError` once `signal`
 * stops it.
 */
// biome-ignore lint/plugin/no-promise-code: Promise consumers require the original AbortSignal reason after runtime interruption.
export async function runV1<A, E>(
  effect: Effect.Effect<A, E, AppApi>,
  { signal }: CallOptions = {}
): Promise<A> {
  if (signal?.aborted) {
    throw stopped(signal);
  }
  const exit = await appRuntime.runPromiseExit(
    effect,
    signal ? { signal } : undefined
  );
  if (Exit.isSuccess(exit)) {
    return exit.value;
  }
  const failure = Cause.findErrorOption(exit.cause);
  if (Option.isSome(failure)) {
    throw failure.value;
  }
  if (signal?.aborted || Cause.hasInterruptsOnly(exit.cause)) {
    throw stopped(signal);
  }
  throw Cause.squash(exit.cause);
}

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

export const callV1 = <Id extends PublicApiOperationId>(
  operationId: Id,
  input: V1Input<Id>,
  options: CallOptions = {}
): Promise<V1Result<Id>> => runV1(v1(operationId, input), options);
