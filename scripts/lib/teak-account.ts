import { Duration, Effect, Schedule, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

// The `/v1` calls a local stack's dev and E2E sign-ins make with an AuthKit
// access token, on Effect's HttpClient: the session-only operations, and
// opening the account's vault the way the web app's first sign-in does.
// Promise forms are kept for the scripts that call them (devAccount.ts,
// verify-teak's api-key.ts). Runs under Bun and under the e2e CLI's Node.

/**
 * A `/v1` call signed in with an AuthKit access token: the answer's JSON, or
 * an Error naming the operation and its status. 204 answers null.
 */
export type V1Call = <T = unknown>(
  method: "DELETE" | "GET" | "PATCH" | "POST",
  path: string,
  body?: unknown
) => Promise<T>;

/** A `/v1` call that answered outside 2xx. */
export class V1CallRefused extends Schema.TaggedError<V1CallRefused>()(
  "V1CallRefused",
  { message: Schema.String, status: Schema.Number }
) {}

const ErrorBody = Schema.Struct({
  code: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
});

/** One `/v1` call as `accessToken` against `apiOrigin`, as an Effect. */
export const v1Request = Effect.fn("v1Request")(function* (
  apiOrigin: string,
  accessToken: string,
  method: "DELETE" | "GET" | "PATCH" | "POST",
  path: string,
  body?: unknown
) {
  const http = yield* HttpClient.HttpClient;
  let request = HttpClientRequest.make(method)(
    `${apiOrigin.replace(/\/$/u, "")}${path}`
  ).pipe(HttpClientRequest.bearerToken(accessToken));
  if (body !== undefined) {
    request = HttpClientRequest.bodyJsonUnsafe(request, body);
  }
  const response = yield* http
    .execute(request)
    .pipe(
      Effect.mapError(
        (error) => new V1CallRefused({ message: error.message, status: 0 })
      )
    );
  if (response.status === 204) {
    return null;
  }
  const answer: unknown = yield* response.json.pipe(
    Effect.orElseSucceed(() => null)
  );
  if (response.status < 200 || response.status >= 300) {
    const refusal = Schema.decodeUnknownOption(ErrorBody)(answer);
    const code = refusal._tag === "Some" ? refusal.value.code : undefined;
    const error = refusal._tag === "Some" ? refusal.value.error : undefined;
    return yield* new V1CallRefused({
      message: `${method} ${path} answered ${response.status}${
        code ? ` ${code}` : ""
      }${error ? `: ${error}` : ""}`,
      status: response.status,
    });
  }
  return answer;
});

export const v1Call =
  (apiOrigin: string, accessToken: string): V1Call =>
  (method, path, body) =>
    Effect.runPromise(
      v1Request(apiOrigin, accessToken, method, path, body).pipe(
        Effect.provide(FetchHttpClient.layer)
      )
    ) as Promise<never>;

const Bootstrap = Schema.Struct({
  reason: Schema.optional(Schema.String),
  status: Schema.Literals(["ok", "verify_email", "frozen", "quarantined"]),
  teakUserId: Schema.optional(Schema.String),
});

/** The bootstrap hasn't opened the vault yet: what it last answered. */
export class VaultNotOpen extends Schema.TaggedError<VaultNotOpen>()(
  "VaultNotOpen",
  { message: Schema.String }
) {}

/**
 * Opens the Teak vault for this WorkOS session the way the web app's first
 * sign-in does, retrying `POST /v1/me/bootstrap` every `interval` until it
 * answers `ok` (a cold Worker can refuse the first calls). Fails with the
 * bootstrap's last answer when `timeout` passes.
 */
export const openTeakAccount = Effect.fn("openTeakAccount")(
  function* (options: {
    accessToken: string;
    apiOrigin: string;
    interval?: Duration.Input;
    timeout?: Duration.Input;
  }) {
    const timeout = options.timeout ?? "45 seconds";
    const opened = yield* v1Request(
      options.apiOrigin,
      options.accessToken,
      "POST",
      "/v1/me/bootstrap",
      { platform: "web" }
    ).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Bootstrap)),
      Effect.mapError((error) => new VaultNotOpen({ message: error.message })),
      Effect.flatMap((result) =>
        result.status === "ok" && result.teakUserId
          ? Effect.succeed(result.teakUserId)
          : Effect.fail(
              new VaultNotOpen({
                message:
                  result.status === "quarantined"
                    ? `quarantined (${result.reason})`
                    : result.status,
              })
            )
      ),
      Effect.retry(
        Schedule.max([
          Schedule.spaced(options.interval ?? "1 second"),
          Schedule.during(timeout),
        ])
      ),
      Effect.mapError(
        (last) =>
          new VaultNotOpen({
            message: `No Teak account after ${Duration.format(Duration.fromInputUnsafe(timeout))}; the bootstrap last answered ${last.message}`,
          })
      )
    );
    return opened;
  }
);

/**
 * {@link openTeakAccount}, answering a `/v1` caller for the session with the
 * Teak user id. Sends with `fetch`.
 */
export const waitForTeakAccount = (options: {
  accessToken: string;
  apiOrigin: string;
  intervalMs?: number;
  timeoutMs?: number;
}): Effect.Effect<{ call: V1Call; teakUserId: string }, VaultNotOpen> =>
  openTeakAccount({
    accessToken: options.accessToken,
    apiOrigin: options.apiOrigin,
    interval: Duration.millis(options.intervalMs ?? 1000),
    timeout: Duration.millis(options.timeoutMs ?? 45_000),
  }).pipe(
    Effect.map((teakUserId) => ({
      call: v1Call(options.apiOrigin, options.accessToken),
      teakUserId,
    })),
    Effect.provide(FetchHttpClient.layer)
  );

/** {@link waitForTeakAccount} for Promise callers (the verify-teak skill's scripts). */
export const teakAccountReady = (
  options: Parameters<typeof waitForTeakAccount>[0]
) => Effect.runPromise(waitForTeakAccount(options));
