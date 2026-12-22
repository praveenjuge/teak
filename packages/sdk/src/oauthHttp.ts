import { readResponseTextWithinLimit } from "@teak/api/boundedResponse";
import { Cause, Data, Duration, Effect, Option, Result } from "effect";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";

// The sign-in's own requests (discovery, tokens, the account check and the
// disconnect) as Effects on HttpClient. They never send cookies, never follow
// a redirect and never carry trace headers: WorkOS's CORS preflight would
// refuse `traceparent`, and a sign-in is no one else's trace.

/**
 * Something outside the SDK failed: the transport, or a callback the client
 * passed in (its store, lock or browser hand-off). The Promise API rethrows
 * `cause` as it was, so callers see the error they always saw.
 */
export class OAuthForeignFailure extends Data.TaggedError(
  "OAuthForeignFailure"
)<{ readonly cause: unknown }> {
  override get message(): string {
    return this.cause instanceof Error
      ? this.cause.message
      : "OAuth request failed";
  }
}

/** An OAuth step that took longer than it may. */
export class OAuthTimedOut extends Data.TaggedError("OAuthTimedOut")<{
  readonly message: string;
}> {}

/** An answer or document the sign-in can't use, in its own words. */
export class OAuthInvalid extends Data.TaggedError("OAuthInvalid")<{
  readonly message: string;
}> {}

/** What a client-supplied callback may answer with. */
export type ForeignAnswer<A> = A | Effect.Effect<A, unknown> | PromiseLike<A>;

/** A client-supplied callback, answering a value, an Effect or a Promise. */
export const foreign = <A>(
  call: () => ForeignAnswer<A>
): Effect.Effect<A, OAuthForeignFailure> => {
  const failure = (cause: unknown) => new OAuthForeignFailure({ cause });
  return Effect.try({ try: call, catch: failure }).pipe(
    Effect.flatMap((value): Effect.Effect<A, OAuthForeignFailure> => {
      if (Effect.isEffect(value)) {
        return Effect.mapError(value as Effect.Effect<A, unknown>, failure);
      }
      return isPromiseLike(value)
        ? Effect.tryPromise({ try: () => value, catch: failure })
        : Effect.succeed(value as A);
    })
  );
};

const isPromiseLike = <A>(value: ForeignAnswer<A>): value is PromiseLike<A> =>
  typeof (value as { then?: unknown } | null)?.then === "function";

/** A body's text read within `maxBytes`, or null when it is longer. */
export const boundedText = (
  response: Response,
  maxBytes: number
): Effect.Effect<string | null, OAuthForeignFailure> =>
  readResponseTextWithinLimit(response, maxBytes).pipe(
    Effect.mapError(({ cause }) => new OAuthForeignFailure({ cause }))
  );

export interface OAuthRequest {
  readonly body?: URLSearchParams;
  /** Ask the server again instead of reusing a copy the browser cached. */
  readonly fresh?: boolean;
  readonly headers?: Record<string, string>;
  readonly method?: "GET" | "POST";
  readonly url: string;
}

/**
 * Sends `request` and reads its answer with `read`, all within `timeoutMs`.
 * `fetch` defaults to the global one at the time of the call.
 */
export const oauthFetch = <A, E>(
  request: OAuthRequest,
  read: (response: Response) => Effect.Effect<A, E>,
  options: { fetch?: typeof fetch; timeoutMs: number; what: string }
): Effect.Effect<A, E | OAuthForeignFailure | OAuthTimedOut> =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    let outgoing = HttpClientRequest.make(request.method ?? "GET")(
      request.url,
      { headers: request.headers ?? {} }
    );
    if (request.body) {
      outgoing = HttpClientRequest.bodyUrlParams(outgoing, request.body);
    }
    const answer = yield* client.execute(outgoing).pipe(
      Effect.catchTag("HttpClientError", (error) =>
        Effect.fail(
          new OAuthForeignFailure({
            cause:
              "cause" in error.reason && error.reason.cause !== undefined
                ? error.reason.cause
                : error,
          })
        )
      )
    );
    const response = Option.getOrThrow(HttpClientResponse.toWeb(answer));
    return yield* read(response).pipe(
      Effect.onInterrupt(() => {
        const body = response.body;
        return body
          ? Effect.ignore(Effect.tryPromise(() => body.cancel()))
          : Effect.void;
      })
    );
  }).pipe(
    Effect.timeoutOrElse({
      duration: Duration.millis(options.timeoutMs),
      orElse: () =>
        Effect.fail(
          new OAuthTimedOut({ message: `${options.what} timed out` })
        ),
    }),
    Effect.provide(FetchHttpClient.layer),
    Effect.provideService(FetchHttpClient.RequestInit, {
      credentials: "omit",
      redirect: "error",
      ...(request.fresh ? { cache: "no-cache" } : {}),
    } as RequestInit),
    Effect.provideService(HttpClient.TracerPropagationEnabled, false),
    options.fetch
      ? Effect.provideService(FetchHttpClient.Fetch, options.fetch)
      : (effect) => effect
  );

/** A JSON object answer read within `maxBytes`, or null for anything else. */
export const readObject =
  (maxBytes: number) =>
  (
    response: Response
  ): Effect.Effect<Record<string, unknown> | null, OAuthForeignFailure> =>
    boundedText(response, maxBytes).pipe(
      Effect.map((text) => {
        const value = text === null ? undefined : parseJson(text);
        return value && typeof value === "object" && !Array.isArray(value)
          ? (value as Record<string, unknown>)
          : null;
      })
    );

const parseJson = (text: string): unknown =>
  Option.getOrUndefined(
    Result.getSuccess(Result.try(() => JSON.parse(text) as unknown))
  );

/** The error a Promise caller sees for a failed sign-in Effect. */
export const promiseError = (cause: Cause.Cause<unknown>): unknown => {
  const error = Cause.squash(cause);
  return error instanceof OAuthForeignFailure ? error.cause : error;
};

/** Runs a sign-in Effect for the Promise API. */
export const runOAuth = <A>(effect: Effect.Effect<A, unknown>): Promise<A> =>
  Effect.runPromise(
    Effect.catchCause(effect, (cause) => Effect.die(promiseError(cause)))
  );
