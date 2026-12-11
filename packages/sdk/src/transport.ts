import {
  makeV1Client,
  V1Bearer,
  type V1CallError,
  type V1CallInput,
  type V1Client,
  V1Headers,
} from "@teak/api/client";
import {
  type PublicApiOperationId,
  publicApiOperationSpec,
  publicApiPathParams,
} from "@teak/shared/publicApiContract";
import { Duration, Effect, Exit, Option } from "effect";
import { FetchHttpClient } from "effect/http";
import { errorFromResponse, TeakApiError } from "./errors";

// How the SDK reaches `/v1`: every call goes through the typed client made
// from the API's contract (`@teak/api/client`, Effect's `HttpApiClient`),
// with the SDK's own rules around it: the credential and its refresh,
// a timeout per attempt, cancelling, retries, and `TeakApiError`s.

/** Where the credential for each call comes from. */
type MaybeToken =
  | Promise<string | null | undefined>
  | string
  | null
  | undefined;

export interface TransportToken {
  getAccessToken: () => MaybeToken;
  onUnauthorized?: (token: string) => MaybeToken;
}

export interface TransportOptions {
  baseUrl: string;
  fetch: typeof fetch;
  retries: number;
  timeoutMs: number;
  tokenProvider: TransportToken;
  userAgent: string;
}

/** One call: path parameters, a typed query, a JSON body, extra headers. */
export interface CallInput {
  body?: unknown;
  headers?: Record<string, string>;
  params?: Record<string, string>;
  query?: object;
  signal?: AbortSignal;
}

/**
 * The body as JSON carries it: what `JSON.stringify` leaves out (a key set
 * to `undefined`, say) isn't sent, as it never was.
 */
const asSent = (body: unknown): unknown => JSON.parse(JSON.stringify(body));

/** The query without the parameters left `undefined`. */
const definedOnly = (query: object) =>
  Object.fromEntries(
    Object.entries(query).filter(([, value]) => value !== undefined)
  );

const RETRY_STATUSES = new Set([429, 502, 503, 504]);
const MAX_RETRY_WAIT_MS = 5000;

/**
 * Reads are always safe to send again, and so is a write that carries an
 * Idempotency-Key: the API answers its replay with the first result.
 */
const canRetry = (operationId: PublicApiOperationId, input: CallInput) => {
  const method = publicApiOperationSpec(operationId).method.toUpperCase();
  return (
    method === "GET" ||
    method === "HEAD" ||
    Boolean(input.headers?.["Idempotency-Key"])
  );
};

const retryDelay = (error: TeakApiError, attempt: number): number | null => {
  const retryable =
    error.code === "NETWORK_ERROR" ||
    error.code === "IN_PROGRESS" ||
    (error.status !== undefined && RETRY_STATUSES.has(error.status));
  if (!retryable) {
    return null;
  }
  if (error.retryAt !== undefined) {
    const wait = Math.max(0, error.retryAt - Date.now());
    return wait > MAX_RETRY_WAIT_MS ? null : wait;
  }
  return Math.min(MAX_RETRY_WAIT_MS, 250 * 2 ** attempt);
};

/** A failure of the typed client, as the SDK's error. */
const asTeakError = (error: V1CallError): TeakApiError => {
  switch (error._tag) {
    case "V1Refused":
      return errorFromResponse(
        new Response(error.text, {
          status: error.status,
          headers: error.headers,
        }),
        error.text
      );
    case "V1InputRejected":
      return new TeakApiError("INVALID_INPUT", error.message);
    case "V1AnswerUnreadable":
      return new TeakApiError("PARSE_ERROR", "Teak returned malformed JSON.", {
        status: error.status,
      });
    default:
      return new TeakApiError("NETWORK_ERROR");
  }
};

/**
 * A fetch whose body stops being read when the request is aborted: a
 * fetch that ignores the abort could otherwise leave a stalled body
 * pending forever, so the body is read through a reader the abort cancels.
 */
const cancellableBodies = (fetchImpl: typeof fetch): typeof fetch =>
  (async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await fetchImpl(input, init);
    const signal = init?.signal;
    if (!(signal && response.body)) {
      return response;
    }
    const reader = response.body.getReader();
    const stop = () => {
      reader.cancel().catch(() => undefined);
    };
    if (signal.aborted) {
      stop();
    }
    signal.addEventListener("abort", stop, { once: true });
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        const { done, value } = await reader.read();
        if (done) {
          signal.removeEventListener("abort", stop);
          controller.close();
          return;
        }
        controller.enqueue(value);
      },
      cancel: (reason) => reader.cancel(reason),
    });
    return new Response(body, {
      headers: response.headers,
      status: response.status,
      statusText: response.statusText,
    });
  }) as typeof fetch;

/** Fails with TIMEOUT once the caller cancels. */
const cancelled = (signal: AbortSignal | undefined) =>
  Effect.callback<never, TeakApiError>((resume) => {
    if (!signal) {
      return;
    }
    const onAbort = () => resume(Effect.fail(new TeakApiError("TIMEOUT")));
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    return Effect.sync(() => signal.removeEventListener("abort", onAbort));
  });

/** Runs an SDK call; rejects with the `TeakApiError` it failed with. */
const runCall = async <A>(effect: Effect.Effect<A, TeakApiError>) => {
  const exit = await Effect.runPromiseExit(effect);
  if (Exit.isSuccess(exit)) {
    return exit.value;
  }
  const failure = exit.cause.reasons.find((reason) => reason._tag === "Fail");
  if (failure) {
    throw (failure as { error: TeakApiError }).error;
  }
  const defect = exit.cause.reasons.find((reason) => reason._tag === "Die");
  throw defect
    ? (defect as { defect: unknown }).defect
    : new Error("Cancelled");
};

export const createTransport = (options: TransportOptions) => {
  let client: V1Client | undefined;
  const fetchImpl = cancellableBodies(options.fetch);
  const v1 = () => {
    client ??= Effect.runSync(
      makeV1Client({ baseUrl: options.baseUrl }).pipe(
        Effect.provide(FetchHttpClient.layer)
      )
    );
    return client;
  };

  /** One attempt, within the timeout and the caller's signal. */
  const attempt = (
    operationId: PublicApiOperationId,
    input: CallInput,
    token: string
  ): Effect.Effect<unknown, TeakApiError> =>
    input.signal?.aborted
      ? Effect.fail(new TeakApiError("TIMEOUT"))
      : v1()
          .call(operationId, {
            ...(input.params ? { params: input.params } : {}),
            ...(input.query ? { query: definedOnly(input.query) } : {}),
            ...(input.body === undefined
              ? {}
              : { payload: asSent(input.body) }),
          } as V1CallInput<typeof operationId>)
          .pipe(
            Effect.mapError(asTeakError),
            Effect.timeoutOption(Duration.millis(options.timeoutMs)),
            Effect.flatMap(
              Option.match({
                onNone: () => Effect.fail(new TeakApiError("TIMEOUT")),
                onSome: Effect.succeed,
              })
            ),
            (sent) => Effect.raceFirst(sent, cancelled(input.signal)),
            Effect.provideService(V1Bearer, token),
            Effect.provideService(V1Headers, {
              ...input.headers,
              "User-Agent": options.userAgent,
            }),
            Effect.provideService(FetchHttpClient.Fetch, fetchImpl)
          );

  /** Attempts until one answers, a failure can't be retried, or none are left. */
  const withRetries = (
    operationId: PublicApiOperationId,
    input: CallInput,
    token: string
  ): Effect.Effect<unknown, TeakApiError> => {
    const allowed = canRetry(operationId, input) ? options.retries : 0;
    const from = (tries: number): Effect.Effect<unknown, TeakApiError> =>
      attempt(operationId, input, token).pipe(
        Effect.catch((error) => {
          const delay = tries < allowed ? retryDelay(error, tries) : null;
          return delay === null
            ? Effect.fail(error)
            : Effect.sleep(Duration.millis(delay)).pipe(
                Effect.andThen(from(tries + 1))
              );
        })
      );
    return from(0);
  };

  const token = (from: () => MaybeToken) =>
    Effect.flatMap(
      Effect.promise(async () => await from()),
      (value): Effect.Effect<string, TeakApiError> =>
        value
          ? Effect.succeed(value)
          : Effect.fail(new TeakApiError("AUTH_REQUIRED"))
    );

  /**
   * Calls an operation by id with its path parameters, query and body;
   * a 401 asks the token provider once for a fresh credential.
   */
  const call = <T>(
    operationId: PublicApiOperationId,
    input: CallInput,
    parser: (payload: unknown) => T
  ): Promise<T> => {
    const missing = publicApiPathParams(operationId).find(
      (name) => !input.params?.[name]
    );
    if (missing) {
      return Promise.reject(
        new TeakApiError("INVALID_INPUT", `${missing} is required.`)
      );
    }
    const { tokenProvider } = options;
    const program = Effect.gen(function* () {
      const first = yield* token(() => tokenProvider.getAccessToken());
      const answer = yield* withRetries(operationId, input, first).pipe(
        Effect.catchIf(
          (error) =>
            error.status === 401 && tokenProvider.onUnauthorized !== undefined,
          (error) =>
            Effect.promise(
              async () => (await tokenProvider.onUnauthorized?.(first)) ?? null
            ).pipe(
              Effect.flatMap((next) =>
                next
                  ? withRetries(operationId, input, next)
                  : Effect.fail(error)
              )
            )
        )
      );
      return yield* Effect.try({
        try: () => parser(answer ?? null),
        catch: (error) =>
          error instanceof TeakApiError
            ? error
            : new TeakApiError("PARSE_ERROR"),
      });
    });
    return runCall(program);
  };

  return { call };
};
