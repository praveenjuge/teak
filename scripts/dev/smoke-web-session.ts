#!/usr/bin/env bun
import { join } from "node:path";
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

const fetchStatus = async (
  url: string,
  init: RequestInit = {}
): Promise<{ location: string | null; status: number }> => {
  const response = await fetch(url, {
    ...init,
    redirect: "manual",
    signal: AbortSignal.timeout(60_000),
  });
  await response.body?.cancel();
  return {
    location: response.headers.get("location"),
    status: response.status,
  };
};

const authenticatedStep = async (
  baseUrl: string,
  config: Parameters<typeof createWorkosTestSession>[0]
): Promise<SmokeStep[]> => {
  let session: Awaited<ReturnType<typeof createWorkosTestSession>>;
  try {
    session = await createWorkosTestSession(config);
  } catch (error) {
    return [
      {
        id: "smoke-workos-session",
        ok: false,
        detail: `signing in as the stack's account failed: ${describeWorkosError(error)}`,
      },
    ];
  }
  const steps: SmokeStep[] = [
    {
      id: "smoke-workos-session",
      ok: true,
      detail: "the stack's account signed in with its password",
    },
  ];
  try {
    const authed = await fetchStatus(`${baseUrl}/`, {
      headers: { Cookie: cookieHeader(session.cookie) },
    });
    steps.push(
      authed.status === 200
        ? {
            id: "smoke-session",
            ok: true,
            detail: "session reaches / with 200",
          }
        : {
            id: "smoke-session",
            ok: false,
            detail: `authenticated GET / returned ${authed.status}${redirectsTo(authed.status, authed.location, baseUrl, "/sign-in") ? " (redirect to /sign-in: the session was rejected)" : ""}`,
          }
    );
  } catch (error) {
    steps.push({
      id: "smoke-session",
      ok: false,
      detail: `authenticated GET / failed: ${error instanceof Error ? error.name : "unknown error"}`,
    });
  }
  return steps;
};

/**
 * Checks the running dev stack's web app: an anonymous visit goes to sign-in,
 * and the stack's account, signed in through its WorkOS emulator, gets the
 * library.
 */
export const runSmoke = async (state: StackState): Promise<SmokeReport> => {
  const baseUrl = state.urls.appOrigin;
  const steps: SmokeStep[] = [];
  const report = (): SmokeReport => ({
    version: SMOKE_VERSION,
    baseUrl,
    ok: steps.every((step) => step.ok),
    steps,
  });

  const anonymous = await fetchStatus(`${baseUrl}/`);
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
    ...(await authenticatedStep(baseUrl, {
      account: state.account,
      apiKey: EMULATOR_API_KEY,
      apiOrigin: state.urls.emulatorOrigin,
      clientId: EMULATOR_CLIENT_ID,
      cookiePassword: EMULATOR_COOKIE_PASSWORD,
      redirectUri: `${baseUrl}/callback`,
    }))
  );
  return report();
};

const main = async (): Promise<void> => {
  const json = process.argv.includes("--json");
  const { phase, state } = currentStack(ROOT);
  if (!(state && phase === "ready" && state.mode === "dev")) {
    console.error(
      "smoke:web: no dev stack is ready in this checkout. Start one with `bun run dev --detach`."
    );
    process.exitCode = 1;
    return;
  }
  const report = await runSmoke(state);
  if (json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    for (const step of report.steps) {
      console.log(`${step.ok ? "✓" : "✗"} ${step.id}: ${step.detail}`);
    }
    console.log(report.ok ? "smoke:web: ok" : "smoke:web: failed");
  }
  process.exitCode = report.ok ? 0 : 1;
};

if (import.meta.main) {
  await main();
}
