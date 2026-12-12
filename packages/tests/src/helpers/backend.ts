import { Effect } from "effect";
import {
  createTeakClient,
  staticTokenProvider,
  type TeakClient,
} from "teak-sdk";
import { runSpec } from "../effect/suite";
import { as, V1 } from "../effect/v1";
import { env } from "./env";

// How a spec reads and writes an account behind the app's back: the public
// API (`/v1`), called with the account's AuthKit session token, as the web
// app itself calls it, so a spec checks what the app wrote where the app
// wrote it. Session-only operations (bootstrap, API keys) go through `v1`.

export type BackendClient = TeakClient;

/** The stack's `/v1`, signed in with an AuthKit session token. */
export const backendOptions = (token: string) => ({
  baseUrl: env.apiUrl,
  // A spec's own writes come in bursts; give a busy local Worker time.
  timeoutMs: 30_000,
  tokenProvider: staticTokenProvider(token),
  userAgent: "teak-e2e",
});

export const backendClient = (token: string): BackendClient =>
  createTeakClient(backendOptions(token));
export class V1Error extends Error {
  readonly body: unknown;
  readonly status: number;

  constructor(operation: string, status: number, body: unknown) {
    super(`${operation} answered ${status}: ${JSON.stringify(body)}`);
    this.body = body;
    this.status = status;
  }
}

/**
 * One `/v1` call the SDK doesn't make (the session-only operations), as
 * `token`, through the Effect harness's `V1.send`, so its answer is held to
 * the contract. Answers the JSON body; throws `V1Error` for any other status.
 */
export const v1 = <T>(
  token: string,
  method: "DELETE" | "GET" | "PATCH" | "POST" | "PUT",
  path: `/v1/${string}`,
  body?: unknown
): Promise<T> =>
  runSpec(
    Effect.gen(function* () {
      const api = yield* V1;
      const answer = yield* api
        .send(method, path, body === undefined ? {} : { body })
        .pipe(as(token));
      if (answer.status < 200 || answer.status >= 300) {
        return yield* Effect.die(
          new V1Error(`${method} ${path}`, answer.status, answer.body)
        );
      }
      return answer.body as T;
    })
  );
