#!/usr/bin/env bun
import { join } from "node:path";
import { Console, Effect, Layer } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { runScript, ScriptFailure } from "../lib/runtime.ts";
import { currentStack, type StackState } from "../lib/stack-state.ts";
import {
  cookieHeader,
  createWorkosTestSession,
  describeWorkosError,
} from "../lib/workos-test-session.ts";
import {
  EMULATOR_API_KEY,
  EMULATOR_CLIENT_ID,
  EMULATOR_COOKIE_PASSWORD,
} from "./local-stack/config.ts";

const ROOT = join(import.meta.dir, "../..");

export const SMOKE_VERSION = 2;

export interface SmokeStep {
  detail: string;
  id: string;
  ok: boolean;
}

export interface SmokeReport {
  baseUrl: string;
  ok: boolean;
  steps: SmokeStep[];
  version: number;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export const redirectsTo = (
  status: number,
  location: string | null,
  baseUrl: string,
  path: string
): boolean => {
  if (!(REDIRECT_STATUSES.has(status) && location)) {
    return false;
  }
  const target = new URL(location, baseUrl);
  return target.origin === new URL(baseUrl).origin && target.pathname === path;
};

/** Hosted AuthKit's authorize endpoint lives on the WorkOS API. */
export const WORKOS_API_ORIGIN = "https://api.workos.com";

/**
 * Whether an anonymous page load was sent to sign in: to the app's own
 * /sign-in, or straight to AuthKit's authorize endpoint on `authOrigin` with
 * this app's /callback.
 */
export const startsSignIn = (
  status: number,
  location: string | null,
  baseUrl: string,
  authOrigin: string = WORKOS_API_ORIGIN
): boolean => {
  if (redirectsTo(status, location, baseUrl, "/sign-in")) {
    return true;
  }
  if (!(REDIRECT_STATUSES.has(status) && location)) {
    return false;
  }
  const target = new URL(location, baseUrl);
  return (
    target.origin === new URL(authOrigin).origin &&
    target.pathname === "/user_management/authorize" &&
    target.searchParams.get("redirect_uri") ===
      `${new URL(baseUrl).origin}/callback`
  );
};

/** Where `url` answers, without following a redirect, within 60 s. */
const fetchStatus = (url: string, headers: Record<string, string> = {}) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.execute(
      HttpClientRequest.get(url, { headers })
    );
    return {
      location: response.headers.location ?? null,
      status: response.status,
    };
  }).pipe(
    Effect.scoped,
    Effect.timeout("60 seconds"),
    Effect.provide(
      Layer.succeed(FetchHttpClient.RequestInit, { redirect: "manual" })
    )
  );

const authenticatedStep = Effect.fnUntraced(function* (
  baseUrl: string,
  config: Parameters<typeof createWorkosTestSession>[0]
) {
  const signedIn = yield* Effect.tryPromise({
    try: () => createWorkosTestSession(config),
    catch: describeWorkosError,
  }).pipe(Effect.result);
  if (signedIn._tag === "Failure") {
    return [
      {
        id: "smoke-workos-session",
        ok: false,
        detail: `signing in as the stack's account failed: ${signedIn.failure}`,
      },
    ] satisfies SmokeStep[];
  }
  const steps: SmokeStep[] = [
    {
      id: "smoke-workos-session",
      ok: true,
      detail: "the stack's account signed in with its password",
    },
  ];
  const authed = yield* fetchStatus(`${baseUrl}/`, {
    Cookie: cookieHeader(signedIn.success.cookie),
  }).pipe(Effect.result);
  if (authed._tag === "Failure") {
    steps.push({
      id: "smoke-session",
      ok: false,
      detail: `authenticated GET / failed: ${authed.failure._tag}`,
    });
  } else {
    const { location, status } = authed.success;
    steps.push(
      status === 200
        ? {
            id: "smoke-session",
            ok: true,
            detail: "session reaches / with 200",
          }
        : {
            id: "smoke-session",
            ok: false,
            detail: `authenticated GET / returned ${status}${redirectsTo(status, location, baseUrl, "/sign-in") ? " (redirect to /sign-in: the session was rejected)" : ""}`,
          }
    );
  }
  return steps;
});

/**
 * Checks the running dev stack's web app: an anonymous visit goes to sign-in,
 * and the stack's account, signed in through its WorkOS emulator, gets the
 * library.
 */
export const runSmoke = Effect.fn("runSmoke")(function* (state: StackState) {
  const baseUrl = state.urls.appOrigin;
  const steps: SmokeStep[] = [];
  const report = (): SmokeReport => ({
    version: SMOKE_VERSION,
    baseUrl,
    ok: steps.every((step) => step.ok),
    steps,
  });

  const anonymous = yield* fetchStatus(`${baseUrl}/`);
  // With TEAK_DEV_PUBLIC_URL, the app's own origin serves the emulator's
  // sign-in (scripts/dev/local-stack/config.ts).
  steps.push(
    [state.urls.emulatorOrigin, baseUrl].some((authOrigin) =>
      startsSignIn(anonymous.status, anonymous.location, baseUrl, authOrigin)
    )
      ? {
          id: "smoke-auth-gate",
          ok: true,
          detail: "anonymous / redirects to sign-in",
        }
      : {
          id: "smoke-auth-gate",
          ok: false,
          detail: `anonymous GET / returned ${anonymous.status} (expected a sign-in redirect)`,
        }
  );
  if (!state.account) {
    steps.push({
      id: "smoke-workos-session",
      ok: false,
      detail: "the stack records no account to sign in with",
    });
    return report();
  }
  steps.push(
    ...(yield* authenticatedStep(baseUrl, {
      account: state.account,
      apiKey: EMULATOR_API_KEY,
      apiOrigin: state.urls.emulatorOrigin,
      clientId: EMULATOR_CLIENT_ID,
      cookiePassword: EMULATOR_COOKIE_PASSWORD,
      redirectUri: `${baseUrl}/callback`,
    }))
  );
  return report();
});

const main = Effect.fn("smokeWeb")(function* (argv: string[]) {
  const json = argv.includes("--json");
  const { phase, state } = currentStack(ROOT);
  if (!(state && phase === "ready" && state.mode === "dev")) {
    return yield* new ScriptFailure({
      message:
        "smoke:web: no dev stack is ready in this checkout. Start one with `bun run dev --detach`.",
    });
  }
  const report = yield* runSmoke(state);
  if (json) {
    yield* Console.log(JSON.stringify(report, null, 2));
  } else {
    for (const step of report.steps) {
      yield* Console.log(`${step.ok ? "✓" : "✗"} ${step.id}: ${step.detail}`);
    }
    yield* Console.log(report.ok ? "smoke:web: ok" : "smoke:web: failed");
  }
  return report.ok ? 0 : 1;
});

if (import.meta.main) {
  runScript(main(process.argv.slice(2)));
}
