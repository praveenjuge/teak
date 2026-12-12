import {
  makeV1Client,
  V1AnswerDrift,
  V1Bearer,
  type V1CallError,
  type V1CallInput,
  type V1Client,
  V1Headers,
} from "@teak/api/client";
import type { PublicApiOperationId } from "@teak/api/contract";
import { v1ReadsBody } from "@teak/api/httpApi";
import type { V1Input, V1Result } from "@teak/api/operations";
import { TEAK_CLIENT_HEADER } from "@teak/shared/publicApiHeaders";
import {
  Cause,
  Context,
  Deferred,
  Effect,
  Exit,
  Layer,
  ManagedRuntime,
  Option,
  Predicate,
  Result,
} from "effect";
import { FetchHttpClient, type HttpClient } from "effect/http";
import { appApiBase } from "./public-env";
import { V1Failed, type V1Failure, V1Refusal } from "./v1Errors";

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

/** The session's access token, or null when signed out. */
export type TokenSource = (options: {
  forceRefresh: boolean;
}) => Effect.Effect<string | null>;
let tokenSource: TokenSource | null = null;
let firstTokenSource = Deferred.makeUnsafe<TokenSource>();
const currentTokenSource = Effect.suspend(() =>
  tokenSource ? Effect.succeed(tokenSource) : Deferred.await(firstTokenSource)
);

/**
 * Called by the auth provider once AuthKit is up. Requests made before then
 * (a route's prewarm as the page boots) wait for it.
 */
export const setAppApiTokenSource = (source: TokenSource | null) => {
  tokenSource = source;
  if (source) {
    Deferred.doneUnsafe(firstTokenSource, Effect.succeed(source));
  } else {
    firstTokenSource = Deferred.makeUnsafe<TokenSource>();
  }
};

/**
 * The signed-in person's access token, or null when signed out: the live
 * library socket (`lib/liveLibrary.ts`) offers it on each connection.
 */
export const appAccessToken: Effect.Effect<string | null> =
  currentTokenSource.pipe(
    Effect.flatMap((source) => source({ forceRefresh: false }))
  );

let onSessionRejected: () => void = () => undefined;

/**
 * Called when the backend refuses the session even with a fresh token, so
 * the app can ask the person to sign in again instead of failing every read.
 */
export const setAppApiSessionRejectedHandler = (handler: () => void) => {
  onSessionRejected = handler;
};

/**
 * How the Worker reaches `/v1` while it renders a page: as the visitor
 * (`token`, from the request's session) and over its own `fetch` (the Core
 * Worker's service binding). Set once by the Worker entry (`server.ts`); the
 * browser never sets it.
 */
export interface WorkerTransport {
  fetch: (request: Request) => Promise<Response>;
  token: () => Promise<string | null>;
}

let workerTransport: WorkerTransport | null = null;

export const setWorkerTransport = (transport: WorkerTransport | null) => {
  workerTransport = transport;
};

const workerFetch = (transport: WorkerTransport): typeof fetch =>
  ((input: RequestInfo | URL, init?: RequestInit) =>
    transport.fetch(new Request(input, init))) as typeof fetch;

/** A refused call's body, read as JSON when it is. */
const refusedBody = (text: string): Record<string, unknown> => {
  const parsed = Result.try(() => JSON.parse(text) as unknown);
  if (Result.isFailure(parsed)) {
    return {};
  }
  const body = parsed.success;
  return Predicate.isObject(body) && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : {};
};

/** A failed call as the app's typed errors. */
const failureOf = (operationId: string, error: V1CallError): V1Failure => {
  switch (error._tag) {
    case "V1Refused": {
      const { code, error: message, ...details } = refusedBody(error.text);
      if (typeof code !== "string" || code === "") {
        return new V1Failed({
          message:
            typeof message === "string"
              ? message
              : `The request failed (${error.status})`,
          operationId,
          status: error.status,
        });
      }
      return new V1Refusal({
        code,
        details,
        message: typeof message === "string" ? message : code,
        operationId,
        status: error.status,
      });
    }
    case "V1InputRejected":
      return new V1Refusal({
        code: "INVALID_INPUT",
        details: {},
        message: error.message,
        operationId,
        status: 400,
      });
    case "V1AnswerUnreadable":
      return new V1Failed({
        message: `Teak answered ${error.status} with malformed JSON`,
        operationId,
        status: error.status,
      });
    default: {
      const cause =
        error.reason._tag === "TransportError" &&
        error.reason.cause instanceof Error
          ? error.reason.cause
          : error;
      return new V1Failed({ cause, message: cause.message, operationId });
    }
  }
};

/** The query without the parameters left out. */
const definedOnly = (query: object) =>
  Object.fromEntries(
    Object.entries(query).filter(
      ([, value]) => value !== undefined && value !== null
    )
  );

/** The body as JSON carries it: a key set to `undefined` isn't sent. */
const asSent = (body: unknown): unknown => JSON.parse(JSON.stringify(body));

/** An answer the contract doesn't describe still reaches the screen. */
const reportAnswerDrift = (operationId: string, problem: string) => {
  console.warn(`[v1] ${operationId} answered outside the contract: ${problem}`);
};

/** The client made from the API's contract, signed in per call. */
export class AppApi extends Context.Service<
  AppApi,
  {
    readonly call: <Id extends PublicApiOperationId>(
      operationId: Id,
      input: V1Input<Id>
    ) => Effect.Effect<V1Result<Id>, V1Failure>;
  }
>()("@teak/web/AppApi") {
  static readonly layer = Layer.effect(
    AppApi,
    Effect.gen(function* () {
      let client: V1Client | undefined;
      const clientOf = Effect.suspend(() => {
        if (client) {
          return Effect.succeed(client);
        }
        const baseUrl = appApiBase();
        if (!baseUrl) {
          return Effect.die(
            new Error("Missing VITE_PUBLIC_API_URL (run: bun run setup)")
          );
        }
        return makeV1Client({ baseUrl }).pipe(
          Effect.provide(FetchHttpClient.layer),
          Effect.tap((made) =>
            Effect.sync(() => {
              client = made;
            })
          )
        );
      });

      const send = <Id extends PublicApiOperationId>(
        operationId: Id,
        input: V1Input<Id>,
        token: string | null,
        fetchImpl: typeof fetch
      ) =>
        Effect.gen(function* () {
          const { params, query, body } = input as {
            body?: unknown;
            params?: Record<string, string>;
            query?: object;
          };
          const readsBody = v1ReadsBody(operationId);
          const answer = yield* (yield* clientOf)
            .call(operationId, {
              ...(params ? { params } : {}),
              ...(query ? { query: definedOnly(query) } : {}),
              ...(readsBody ? { payload: asSent(body ?? {}) } : {}),
            } as V1CallInput<Id>)
            .pipe(
              Effect.provideService(V1Bearer, token ?? undefined),
              Effect.provideService(V1Headers, {
                [TEAK_CLIENT_HEADER]: "web",
              }),
              Effect.provideService(V1AnswerDrift, reportAnswerDrift),
              Effect.provideService(FetchHttpClient.Fetch, fetchImpl),
              Effect.mapError((error) => failureOf(operationId, error))
            );
          return (answer ?? null) as V1Result<Id>;
        });

      const unauthorized = (error: V1Failure) =>
        error._tag === "V1Refusal" && error.status === 401;

      const call = <Id extends PublicApiOperationId>(
        operationId: Id,
        input: V1Input<Id>
      ): Effect.Effect<V1Result<Id>, V1Failure> =>
        Effect.gen(function* () {
          if (workerTransport) {
            const transport = workerTransport;
            const token = yield* Effect.promise(() => transport.token());
            return yield* send(
              operationId,
              input,
              token,
              workerFetch(transport)
            );
          }
          const source = yield* currentTokenSource;
          const token = yield* source({ forceRefresh: false });
          return yield* send(operationId, input, token, globalThis.fetch).pipe(
            // An access token can expire between asking for it and using
            // it: try once more with a fresh one, and if the API still
            // refuses the session, ask the person to sign in again.
            Effect.catchIf(
              (error) => unauthorized(error) && token !== null,
              () =>
                source({ forceRefresh: true }).pipe(
                  Effect.flatMap((fresh) =>
                    send(operationId, input, fresh, globalThis.fetch)
                  ),
                  Effect.tapError((error) =>
                    unauthorized(error)
                      ? Effect.sync(() => onSessionRejected())
                      : Effect.void
                  )
                )
            )
          );
        }).pipe(
          Effect.withSpan(`v1 ${operationId}`, {
            attributes: { "teak.v1.operation": operationId },
          })
        );

      return AppApi.of({ call });
    })
  );
}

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

/** The app's runtime for `/v1` calls, built on first use. */
export const appRuntime = ManagedRuntime.make(
  Layer.mergeAll(AppApi.layer, tracingLayer)
);

/** How a call can be stopped, such as a write that waited too long. */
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

/** Runs one `/v1` operation as the signed-in person and returns its answer. */
export const callV1 = <Id extends PublicApiOperationId>(
  operationId: Id,
  input: V1Input<Id>,
  options: CallOptions = {}
): Promise<V1Result<Id>> => runV1(v1(operationId, input), options);
