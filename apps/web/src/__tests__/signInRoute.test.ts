import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  mock,
  setSystemTime,
  test,
} from "bun:test";
import { it, runTest } from "@teak/shared/testing/effectTest";
import { sessionEncryption } from "@workos/authkit-session";
import { Effect, Option } from "effect";
import { withRequest } from "../server/requestStorage";
import { ServerTimings } from "../server/serverTiming";

const originalFetch = globalThis.fetch;
const keys = [
  "VITE_PUBLIC_API_URL",
  "WORKOS_CLIENT_ID",
  "WORKOS_API_KEY",
  "WORKOS_COOKIE_PASSWORD",
  "VITE_PUBLIC_WORKOS_REDIRECT_URI",
  "NODE_ENV",
];
const originalEnvironment = Object.fromEntries(
  keys.map((key) => [key, process.env[key]])
);
const cookiePassword = "test-session-password-for-fixtures-only";
process.env.WORKOS_CLIENT_ID = "client_web123";
Reflect.deleteProperty(process.env, "WORKOS_API_KEY");
process.env.WORKOS_COOKIE_PASSWORD = cookiePassword;
process.env.VITE_PUBLIC_WORKOS_REDIRECT_URI =
  "http://localhost:3142/app/callback";
Object.assign(process.env, { NODE_ENV: "development" });
process.env.VITE_PUBLIC_API_URL = "https://sign-up-tests.example/api";

const requestSession = await import("../server/requestSession");
type Session = InstanceType<typeof requestSession.RequestSession>;
let session: Session;
const sessionOf = (user: { id: string } | null, cookie = "") =>
  new requestSession.RequestSession(
    new Request("http://localhost:3142/app/", { headers: { cookie } }),
    { user } as Session["auth"]
  );

mock.module("cloudflare:workers", () => ({
  env: {
    BACKEND: {
      fetch: (request: Request) =>
        globalThis.fetch(request.url, {
          method: request.method,
          headers: request.headers,
        }),
    },
  },
}));
const { setWorkerTransport } = await import("../lib/appApi");
const { readV1ThroughBackendWorker } = await import("../server/backendWorker");
readV1ThroughBackendWorker();

const { workerResponse } = await import("../server/workerRoutes");

/** Asks the Worker's routes, as `server.ts` does. */
const visit = (url: string) => {
  const context = { nonce: "", session, timings: new ServerTimings(0) };
  return withRequest(context, workerResponse(new Request(url), context)).pipe(
    Effect.map(Option.getOrThrow)
  );
};

const offline = ((input: RequestInfo | URL) => {
  throw new Error(`Sign-in must not reach ${String(input)}`);
}) as typeof fetch;

const authorizeParams = (response: Response) => {
  const authorize = new URL(response.headers.get("location") ?? "");
  expect(`${authorize.origin}${authorize.pathname}`).toBe(
    "https://api.workos.com/user_management/authorize"
  );
  return authorize.searchParams;
};

let clock = Date.parse("2026-11-21T00:00:00Z");
beforeEach(() => {
  clock += 10 * 60_000;
  setSystemTime(clock);
  globalThis.fetch = offline;
  session = sessionOf(null);
});
afterEach(() => {
  globalThis.fetch = originalFetch;
  setSystemTime();
});

describe("WorkOS Initiate login URI", () => {
  test.each([
    ["/settings?tab=account", "/app/settings?tab=account"],
    ["https://evil.example/", "/app/"],
    ["//evil.example/", "/app/"],
    ["/sign-in", "/app/"],
    ["/sign-up/", "/app/"],
  ])("starts an AuthKit sign-in with PKCE (next=%s)", (next, returnTo) =>
    runTest(
      Effect.scoped(
        Effect.gen(function* () {
          const response = yield* visit(
            `http://localhost:3142/app/sign-in?next=${encodeURIComponent(next)}`
          );
          expect(response.status).toBe(303);
          expect(response.headers.get("cache-control")).toBe("no-store");
          const params = authorizeParams(response);
          expect(Object.fromEntries(params)).toMatchObject({
            client_id: "client_web123",
            provider: "authkit",
            redirect_uri: "http://localhost:3142/app/callback",
            response_type: "code",
            screen_hint: "sign-in",
            code_challenge_method: "S256",
          });
          const state = yield* Effect.promise(() =>
            sessionEncryption.unsealData<{
              returnPathname: string;
            }>(params.get("state") ?? "", { password: cookiePassword })
          );
          expect(state.returnPathname).toBe(returnTo);
        })
      )
    )
  );

  it.live("binds the sign-in to this browser with a short-lived cookie", () =>
    Effect.gen(function* () {
      const response = yield* visit("http://localhost:3142/app/sign-in");
      const state = authorizeParams(response).get("state") ?? "";
      expect(session.cookies).toHaveLength(1);
      expect(session.cookies[0]).toStartWith("wos-auth-verifier-");
      expect(session.cookies[0]).toContain(`=${encodeURIComponent(state)};`);
      expect(session.cookies[0]).toContain("HttpOnly");
    })
  );

  it.live("clears sign-ins left unfinished once they pile up", () =>
    Effect.gen(function* () {
      const names = Array.from(
        { length: 12 },
        (_, index) => `wos-auth-verifier-${index.toString(16).padStart(8, "0")}`
      );
      session = sessionOf(null, names.map((name) => `${name}=old`).join("; "));
      yield* visit("http://localhost:3142/app/sign-in");
      const [started, ...cleared] = session.cookies;
      expect(started).not.toContain("Max-Age=0");
      expect(cleared.map((cookie) => cookie.split("=")[0])).toEqual(names);
      expect(cleared.every((cookie) => cookie.includes("Max-Age=0"))).toBe(
        true
      );
    })
  );

  // A signed-in visit with a protocol-relative next goes home: sign-in-entry's
  // end-to-end spec.

  test.each(["/sign-in?renew=1&next=%2Fsettings", "/sign-in?reauth=1"])(
    "lets a signed-in visit to %s start AuthKit",
    (path) =>
      runTest(
        Effect.scoped(
          Effect.gen(function* () {
            session = sessionOf({ id: "user_test" });
            const response = yield* visit(`http://localhost:3142/app${path}`);
            expect(authorizeParams(response).get("screen_hint")).toBe(
              "sign-in"
            );
          })
        )
      )
  );
});

let authModeReads = 0;
// `GET /v1/auth/config`, read signed out.
const authMode = (signupsDisabled: boolean) =>
  ((input: RequestInfo | URL, init?: RequestInit) => {
    if (
      String(input) !== "https://sign-up-tests.example/api/v1/auth/config" ||
      new Headers(init?.headers).has("Authorization")
    ) {
      return offline(input);
    }
    authModeReads += 1;
    return Promise.resolve(
      Response.json({
        primary: "workos",
        signupsDisabled,
        accountChangesPaused: false,
        minimumAppVersions: { android: "1.1.0", apple: "1.1.0" },
      })
    );
  }) as typeof fetch;

describe("WorkOS sign-up route", () => {
  it.live("starts AuthKit on the sign-up screen", () =>
    Effect.gen(function* () {
      globalThis.fetch = authMode(false);
      const response = yield* visit(
        "http://localhost:3142/app/sign-up?next=%2Fsettings"
      );
      expect(response.status).toBe(303);
      const params = authorizeParams(response);
      expect(params.get("screen_hint")).toBe("sign-up");
      expect(params.get("client_id")).toBe("client_web123");
    })
  );

  test.each([
    ["sign-ups are paused", authMode(true)],
    ["the pause flag can't be read", offline],
  ])("opens the sign-in screen when %s", (_name, fetchImpl) =>
    runTest(
      Effect.scoped(
        Effect.gen(function* () {
          globalThis.fetch = fetchImpl;
          const response = yield* visit("http://localhost:3142/app/sign-up");
          expect(response.status).toBe(303);
          expect(authorizeParams(response).get("screen_hint")).toBe("sign-in");
        })
      )
    )
  );

  it.live("reads the pause switch at most once a minute", () =>
    Effect.gen(function* () {
      globalThis.fetch = authMode(false);
      authModeReads = 0;
      yield* visit("http://localhost:3142/app/sign-up");
      setSystemTime(clock + 30_000);
      yield* visit("http://localhost:3142/app/sign-up");
      expect(authModeReads).toBe(1);
      setSystemTime(clock + 61_000);
      yield* visit("http://localhost:3142/app/sign-up");
      expect(authModeReads).toBe(2);
    })
  );
});

describe("sign-in after a failed callback", () => {
  it.live("asks for credentials again", () =>
    Effect.gen(function* () {
      const response = yield* visit(
        "http://localhost:3142/app/sign-in?reauth=1"
      );
      expect(authorizeParams(response).get("max_age")).toBe("0");
    })
  );
  it.live("ordinary sign-ins reuse the AuthKit session", () =>
    Effect.gen(function* () {
      const response = yield* visit("http://localhost:3142/app/sign-in");
      expect(authorizeParams(response).has("max_age")).toBe(false);
    })
  );
});

afterAll(() => {
  setWorkerTransport(null);
  for (const key of keys) {
    const value = originalEnvironment[key];
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
});
