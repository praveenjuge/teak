import {
  makeV1Client,
  V1AnswerDrift,
  V1Bearer,
  type V1CallError,
  type V1CallInput,
  type V1Client,
  V1Headers,
} from "@teak/api/client";
import type { V1Input, V1Result } from "@teak/api/operations";
import { AppError } from "@teak/shared/appError";
import {
  type PublicApiOperationId,
  publicApiOperationSpec,
} from "@teak/shared/publicApiContract";
import { TEAK_CLIENT_HEADER } from "@teak/shared/publicApiHeaders";
import type { Value } from "@teak/shared/wireValue";
import { Effect, Exit } from "effect";
import { FetchHttpClient } from "effect/http";
import { appApiBase } from "./public-env";

/**
 * The web app's one way to the backend: a public API (`/v1`) operation by
 * its ID (`packages/shared/publicApiContract.ts`), sent through the typed
 * client made from the API's contract (`@teak/api/client`, Effect's
 * `HttpApiClient`), typed for screens from the same schemas
 * (`packages/api/src/operations.ts`) and signed in with the AuthKit
 * session. It answers with the operation's result, or fails: a
 * refusal arrives as an `AppError` with its code, anything else as a plain
 * `Error`.
 */

/** The session's access token, or null when signed out. */
export type TokenSource = (options: {
  forceRefresh: boolean;
}) => Promise<string | null>;

let tokenSource: TokenSource | null = null;
let tokenSourceReady: (source: TokenSource) => void = () => undefined;
const firstTokenSource = new Promise<TokenSource>((resolve) => {
  tokenSourceReady = resolve;
});

/**
 * Called by the auth provider once AuthKit is up. Requests made before then
 * (a route's prewarm as the page boots) wait for it.
 */
export const setAppApiTokenSource = (source: TokenSource | null) => {
  tokenSource = source;
  if (source) {
    tokenSourceReady(source);
  }
};

const currentTokenSource = (): Promise<TokenSource> | TokenSource =>
  tokenSource ?? firstTokenSource;

let onSessionRejected: () => void = () => undefined;

/**
 * Called when the backend refuses the session even with a fresh token, so
 * the app can ask the person to sign in again instead of failing every read.
 */
export const setAppApiSessionRejectedHandler = (handler: () => void) => {
  onSessionRejected = handler;
};

/** How a call can be stopped, such as a write that waited too long. */
export interface CallOptions {
  signal?: AbortSignal;
}

// The operation each failure came from, so a screen's error boundary can
// catch failures of its own read.
const failedFunctions = new WeakMap<object, string>();

/** The operation a failure from `callV1` came from. */
export const failedFunctionOf = (error: unknown): string | undefined =>
  typeof error === "object" && error !== null
    ? failedFunctions.get(error)
    : undefined;

interface V1ErrorBody {
  code?: string;
  error?: string;
  [extra: string]: unknown;
}

/**
 * A refused `/v1` call as the `AppError` screens already read: its `code`,
 * its message, and any other field the answer carries.
 */
const v1FailureOf = (status: number, body: V1ErrorBody): Error => {
  const { code, error, ...extras } = body;
  if (!code) {
    return new Error(error ?? `The request failed (${status})`);
  }
  return new AppError({
    code,
    message: error ?? code,
    status,
    ...(extras as Record<string, Value>),
  });
};

/** The client made from the API's contract, built on first use. */
let client: V1Client | undefined;
const v1Client = (): V1Client => {
  if (!client) {
    const baseUrl = appApiBase();
    if (!baseUrl) {
      throw new Error("Missing VITE_PUBLIC_API_URL (run: bun run setup)");
    }
    client = Effect.runSync(
      makeV1Client({ baseUrl }).pipe(Effect.provide(FetchHttpClient.layer))
    );
  }
  return client;
};

/** The browser's own `fetch`, read when each call is sent. */
const browserFetch = ((input: RequestInfo | URL, init?: RequestInit) =>
  globalThis.fetch(input, init)) as typeof fetch;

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

const abortError = () =>
  new DOMException("The operation was aborted.", "AbortError");

// The status each refusal came with.
const refusedWith = new WeakMap<Error, number>();

/** What a failed call throws: an `AppError` for a refusal, else an `Error`. */
const thrownFor = (error: V1CallError): Error => {
  switch (error._tag) {
    case "V1Refused": {
      let body: V1ErrorBody = {};
      try {
        body = JSON.parse(error.text) as V1ErrorBody;
      } catch {
        // Not JSON: the status says enough.
      }
      const failure = v1FailureOf(error.status, body);
      refusedWith.set(failure, error.status);
      return failure;
    }
    case "V1InputRejected":
      return new AppError({
        code: "INVALID_INPUT",
        message: error.message,
        status: 400,
      });
    case "V1AnswerUnreadable":
      return new Error(`Teak answered ${error.status} with malformed JSON`);
    default:
      return error.reason._tag === "TransportError" &&
        error.reason.cause instanceof Error
        ? error.reason.cause
        : new Error(error.message);
  }
};

/** One call through the client, as `token`, over `fetchImpl`. */
const send = async <Id extends PublicApiOperationId>(
  operationId: Id,
  input: V1Input<Id>,
  token: string | null,
  fetchImpl: typeof fetch,
  signal?: AbortSignal
): Promise<V1Result<Id>> => {
  if (signal?.aborted) {
    throw abortError();
  }
  const { params, query, body } = input as {
    body?: unknown;
    params?: Record<string, string>;
    query?: object;
  };
  const { body: readsBody } = publicApiOperationSpec(operationId);
  const exit = await Effect.runPromiseExit(
    v1Client()
      .call(operationId, {
        ...(params ? { params } : {}),
        ...(query ? { query: definedOnly(query) } : {}),
        ...(readsBody ? { payload: asSent(body ?? {}) } : {}),
      } as V1CallInput<Id>)
      .pipe(
        Effect.provideService(V1Bearer, token ?? undefined),
        Effect.provideService(V1Headers, { [TEAK_CLIENT_HEADER]: "web" }),
        Effect.provideService(V1AnswerDrift, reportAnswerDrift),
        Effect.provideService(FetchHttpClient.Fetch, fetchImpl)
      ),
    signal ? { signal } : undefined
  );
  if (Exit.isSuccess(exit)) {
    return (exit.value ?? null) as V1Result<Id>;
  }
  const failure = exit.cause.reasons.find((reason) => reason._tag === "Fail");
  if (failure) {
    throw thrownFor((failure as { error: V1CallError }).error);
  }
  if (signal?.aborted) {
    throw abortError();
  }
  const defect = exit.cause.reasons.find((reason) => reason._tag === "Die");
  throw defect ? (defect as { defect: unknown }).defect : abortError();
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

const isUnauthorized = (error: unknown) =>
  error instanceof Error && refusedWith.get(error) === 401;

/** Runs one `/v1` operation as the signed-in person and returns its answer. */
export async function callV1<Id extends PublicApiOperationId>(
  operationId: Id,
  input: V1Input<Id>,
  { signal }: CallOptions = {}
): Promise<V1Result<Id>> {
  try {
    if (workerTransport) {
      return await send(
        operationId,
        input,
        await workerTransport.token(),
        workerFetch(workerTransport)
      );
    }
    const source = await currentTokenSource();
    const token = await source({ forceRefresh: false });
    try {
      return await send(operationId, input, token, browserFetch, signal);
    } catch (error) {
      // An access token can expire between asking for it and using it.
      if (!(isUnauthorized(error) && token)) {
        throw error;
      }
    }
    try {
      return await send(
        operationId,
        input,
        await source({ forceRefresh: true }),
        browserFetch,
        signal
      );
    } catch (error) {
      if (isUnauthorized(error)) {
        onSessionRejected();
      }
      throw error;
    }
  } catch (error) {
    if (error instanceof Error) {
      failedFunctions.set(error, operationId);
    }
    throw error;
  }
}
