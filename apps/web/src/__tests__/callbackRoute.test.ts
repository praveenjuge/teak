import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  spyOn,
  test,
} from "bun:test";
import { it, runTest } from "@teak/shared/testing/effectTest";
import { Effect, Option } from "effect";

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
process.env.WORKOS_CLIENT_ID = "client_web123";
Reflect.deleteProperty(process.env, "WORKOS_API_KEY");
process.env.WORKOS_COOKIE_PASSWORD = "test-session-password-for-fixtures-only";
process.env.VITE_PUBLIC_WORKOS_REDIRECT_URI =
  "http://localhost:3142/app/callback";
Object.assign(process.env, { NODE_ENV: "development" });
process.env.VITE_PUBLIC_API_URL = "https://callback-tests.example/api";
const { authkit, RequestSession, setCookiesIn } =
  await import("../server/requestSession");
const { configureWorkos } = await import("../server/workos");
const { workerResponse } = await import("../server/workerRoutes");

const callback = (url: string, cookie?: string) => {
  const request = new Request(url, { headers: cookie ? { cookie } : {} });
  return workerResponse(request, {
    nonce: "",
    session: new RequestSession(request),
  }).pipe(Effect.map(Option.getOrThrow));
};

// AuthKit verifies the access token against the client's JWKS on callback, so
// the fake WorkOS signs a real one.
const signingKey = await crypto.subtle.generateKey(
  {
    name: "RSASSA-PKCS1-v1_5",
    modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]),
    hash: "SHA-256",
  },
  true,
  ["sign", "verify"]
);
const publicJwk = {
  ...(await crypto.subtle.exportKey("jwk", signingKey.publicKey)),
  kid: "test-key",
  alg: "RS256",
  use: "sig",
};
const base64url = (bytes: Uint8Array) =>
  Buffer.from(bytes).toString("base64url");
const encodePart = (value: object) =>
  base64url(new TextEncoder().encode(JSON.stringify(value)));
const signedPart = `${encodePart({ alg: "RS256", kid: "test-key", typ: "JWT" })}.${encodePart(
  {
    sub: "user_test",
    sid: "session_test",
    iss: "https://api.workos.com/user_management/client_web123",
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 300,
  }
)}`;
const ACCESS_TOKEN = `${signedPart}.${base64url(
  new Uint8Array(
    await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      signingKey.privateKey,
      new TextEncoder().encode(signedPart)
    )
  )
)}`;
let reached: string[] = [];
let authenticationMethod: string | undefined = "Password";

// WorkOS's code exchange and JWKS are the only network this flow may reach.
const network = ((input: RequestInfo | URL) => {
  const url = String(input instanceof Request ? input.url : input);
  reached.push(url);
  const now = new Date().toISOString();
  if (url === "https://api.workos.com/user_management/authenticate") {
    return Promise.resolve(
      Response.json({
        access_token: ACCESS_TOKEN,
        refresh_token: "refresh_test",
        authentication_method: authenticationMethod,
        user: {
          object: "user",
          id: "user_test",
          email: "test@example.org",
          email_verified: true,
          first_name: null,
          last_name: null,
          profile_picture_url: null,
          last_sign_in_at: null,
          external_id: null,
          metadata: {},
          created_at: now,
          updated_at: now,
        },
      })
    );
  }
  if (url === "https://api.workos.com/sso/jwks/client_web123") {
    return Promise.resolve(Response.json({ keys: [publicJwk] }));
  }
  return Promise.reject(new Error(`Callback must not reach ${url}`));
}) as typeof fetch;

// Starts a real AuthKit sign-in, as /sign-in does, so the callback gets a
// state bound to its PKCE cookie.
const startedSignIn = Effect.fnUntraced(function* () {
  const { redirectUri } = yield* configureWorkos;
  const started = yield* Effect.promise(() =>
    authkit.createSignIn(undefined, {
      redirectUri,
      returnPathname: "/app/settings?tab=account",
    })
  );
  const state = new URL(started.url).searchParams.get("state") ?? "";
  const cookie =
    setCookiesIn(started.headers)
      .find((value) => value.startsWith("wos-auth-verifier-"))
      ?.split(";")[0] ?? "";
  return { state, cookie };
});

const finishSignIn = Effect.fnUntraced(function* () {
  const { state, cookie } = yield* startedSignIn();
  return yield* callback(
    `http://localhost:3142/app/callback?code=code_test&state=${encodeURIComponent(state)}`,
    cookie
  );
});

const setCookie = (response: Response, name: string) =>
  response.headers.getSetCookie().find((value) => value.startsWith(`${name}=`));

beforeEach(() => {
  globalThis.fetch = network;
  reached = [];
  authenticationMethod = "Password";
});
afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("sign-in callback", () => {
  it.live(
    "returns to the deep link with a session the next request can open",
    () =>
      Effect.gen(function* () {
        const response = yield* finishSignIn();
        expect(response.status).toBe(307);
        expect(response.headers.get("location")).toBe(
          "http://localhost:3142/app/settings?tab=account"
        );
        expect(setCookie(response, "teak_session_hint")).toStartWith(
          "teak_session_hint=1;"
        );
        const session = setCookie(response, "wos-session");
        expect(session).toContain("HttpOnly");
        expect(session).toContain("SameSite=Lax");
        expect(
          response.headers
            .getSetCookie()
            .some(
              (cookie) =>
                cookie.startsWith("wos-auth-verifier-") &&
                cookie.includes("Max-Age=0")
            )
        ).toBe(true);
        const { auth } = yield* Effect.promise(() =>
          authkit.withAuth(
            new Request("http://localhost:3142/app/settings", {
              headers: { cookie: session?.split(";")[0] ?? "" },
            })
          )
        );
        expect(auth.user?.id).toBe("user_test");
        expect(auth.sessionId).toBe("session_test");
      })
  );

  it.live("clears only the pending verifier if the user cancels sign-in", () =>
    Effect.gen(function* () {
      const { state, cookie } = yield* startedSignIn();
      const response = yield* callback(
        `http://localhost:3142/app/callback?error=access_denied&state=${encodeURIComponent(state)}`,
        cookie
      );
      expect(reached).toEqual([]);
      expect(response.headers.get("location")).toBe(
        "http://localhost:3142/app/sign-in?reauth=1"
      );
      expect(response.headers.getSetCookie()).toHaveLength(1);
      expect(setCookie(response, cookie.split("=")[0])).toContain("Max-Age=0");
    })
  );

  it.live("remembers how the account signed in, for its first ensureUser", () =>
    Effect.gen(function* () {
      authenticationMethod = "GoogleOAuth";
      const method = setCookie(yield* finishSignIn(), "teak_auth_method");
      expect(method).toStartWith("teak_auth_method=GoogleOAuth;");
      expect(method).toContain("Max-Age=600");
    })
  );

  it.live("sends a bare /callback to sign-in without logging a failure", () =>
    Effect.gen(function* () {
      const error = spyOn(console, "error").mockImplementation(() => undefined);
      yield* Effect.gen(function* () {
        const response = yield* callback("http://localhost:3142/app/callback");
        expect(reached).toEqual([]);
        expect(error).not.toHaveBeenCalled();
        expect(response.status).toBe(302);
        expect(response.headers.get("location")).toBe(
          "http://localhost:3142/app/sign-in"
        );
        expect(response.headers.getSetCookie()).toEqual([]);
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            error.mockRestore();
          })
        )
      );
    })
  );

  test.each([
    ["no state (reset email return)", "?code=reset", undefined],
    ["no PKCE cookie", "?code=reset&state=sealed", undefined],
    [
      "state not bound to the PKCE cookie",
      "?code=reset&state=forged",
      "wos-auth-verifier=other",
    ],
  ])(
    "restarts sign-in without redeeming the code: %s",
    (_name, query, cookie) =>
      runTest(
        Effect.scoped(
          Effect.gen(function* () {
            const error = spyOn(console, "error").mockImplementation(
              () => undefined
            );
            yield* Effect.gen(function* () {
              const response = yield* callback(
                `http://localhost:3142/app/callback${query}`,
                cookie
              );
              // The SDK catches upstream failures, so this checks the calls: no
              // code exchange may reach WorkOS.
              expect(reached).toEqual([]);
              expect(response.status).toBe(302);
              expect(response.headers.get("location")).toBe(
                "http://localhost:3142/app/sign-in?reauth=1"
              );
              expect(setCookie(response, "wos-session")).toBeUndefined();
              expect(setCookie(response, "teak_session_hint")).toBeUndefined();
              if (query.includes("state=")) {
                expect(
                  response.headers
                    .getSetCookie()
                    .some(
                      (value) =>
                        value.startsWith("wos-auth-verifier-") &&
                        value.includes("Max-Age=0")
                    )
                ).toBe(true);
              }
            }).pipe(
              Effect.ensuring(
                Effect.sync(() => {
                  error.mockRestore();
                })
              )
            );
          })
        )
      )
  );
});

afterAll(() => {
  for (const key of keys) {
    const value = originalEnvironment[key];
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
});
