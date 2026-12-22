/**
 * Signs a fresh WorkOS emulator account in against this checkout's running
 * E2E stack, for the native apps' UI flows (apps/apple/scripts/e2e-session.ts,
 * apps/android/scripts/e2e-session.ts).
 */
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { Data, Effect, Result, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import {
  EMULATOR_API_KEY,
  EMULATOR_CLIENT_ID,
  edgeApiUrl,
} from "../dev/local-stack/config.ts";
import { currentStack, type StackState } from "./stack-state.ts";

const ROOT = join(import.meta.dir, "../..");

export class E2eStackMissing extends Data.TaggedError("E2eStackMissing")<{
  readonly message: string;
}> {}

export const checkE2eStack = (
  root = ROOT
): Result.Result<StackState, E2eStackMissing> => {
  const { phase, state } = currentStack(root);
  return phase === "ready" && state?.mode === "e2e"
    ? Result.succeed(state)
    : Result.fail(
        new E2eStackMissing({
          message:
            "Start the E2E stack first: bun run --cwd packages/tests e2e:stack",
        })
      );
};

/** `checkE2eStack` for callers outside an Effect: throws its failure. */
export const loadE2eStack = (root?: string): StackState =>
  Result.getOrThrow(checkE2eStack(root));

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export class EmulatorRefused extends Schema.TaggedError<EmulatorRefused>()(
  "EmulatorRefused",
  { message: Schema.String }
) {}

/** `path` on the emulator, which must run on this machine. */
export const checkLoopbackUrl = (
  path: string,
  origin: string
): Result.Result<URL, EmulatorRefused> => {
  const url = URL.parse(path, origin);
  return url && LOOPBACK_HOSTS.has(url.hostname)
    ? Result.succeed(url)
    : Result.fail(
        new EmulatorRefused({
          message: `The E2E emulator must run on this machine, not ${url?.hostname ?? origin}`,
        })
      );
};

/** `checkLoopbackUrl` for callers outside an Effect: throws its failure. */
export const loopbackUrl = (path: string, origin: string): URL =>
  Result.getOrThrow(checkLoopbackUrl(path, origin));

const emulator = Effect.fn("emulator")(function* (
  origin: string,
  path: string,
  body: unknown
) {
  const url = yield* Effect.fromResult(checkLoopbackUrl(path, origin));
  const http = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk);
  const response = yield* http
    .execute(
      HttpClientRequest.post(url).pipe(
        HttpClientRequest.bearerToken(EMULATOR_API_KEY),
        HttpClientRequest.bodyJsonUnsafe(body)
      )
    )
    .pipe(
      Effect.mapError(
        (error) =>
          new EmulatorRefused({
            message: `Emulator ${path} failed: ${error.response?.status ?? error.message}`,
          })
      )
    );
  return yield* response.json.pipe(
    Effect.mapError(
      () =>
        new EmulatorRefused({ message: `Emulator ${path} answered no JSON` })
    )
  );
});

export interface E2eUrls {
  appOrigin: string;
  edgeApiUrl: string;
  emulatorOrigin: string;
}

export const e2eUrls = (stack: StackState): E2eUrls => ({
  appOrigin: stack.urls.appOrigin,
  edgeApiUrl: edgeApiUrl(stack.ports),
  emulatorOrigin: stack.urls.emulatorOrigin,
});

export interface E2eSession {
  email: string;
  response: { user: { id: string } };
  stack: StackState;
  urls: E2eUrls;
}

export const makeSession = Effect.fn("makeSession")(function* (label: string) {
  const stack = yield* Effect.fromResult(checkE2eStack());
  const urls = e2eUrls(stack);
  const email = `e2e-${label}-${Date.now()}-${randomBytes(4).toString("hex")}@example.org`;
  const password = `Teak-${randomBytes(12).toString("hex")}-Aa1`;
  yield* emulator(urls.emulatorOrigin, "/user_management/users", {
    email,
    email_verified: true,
    first_name: "Teak",
    last_name: "Test",
    password,
  });
  const response = (yield* emulator(
    urls.emulatorOrigin,
    "/user_management/authenticate",
    {
      client_id: EMULATOR_CLIENT_ID,
      client_secret: EMULATOR_API_KEY,
      email,
      grant_type: "password",
      password,
    }
  )) as E2eSession["response"];
  return { email, response, stack, urls } satisfies E2eSession;
});

export const createSession = (label: string): Promise<E2eSession> =>
  Effect.runPromise(
    makeSession(label).pipe(Effect.provide(FetchHttpClient.layer))
  );
