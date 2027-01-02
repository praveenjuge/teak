import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
} from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
import { sessionEncryption } from "@workos/authkit-session";
import { Effect, Option } from "effect";
import { SESSION_TOKEN_PATH } from "@/lib/authUrls";

const originalFetch = globalThis.fetch;
const keys = [
  "WORKOS_CLIENT_ID",
  "WORKOS_API_KEY",
  "WORKOS_COOKIE_PASSWORD",
  "VITE_PUBLIC_WORKOS_REDIRECT_URI",
  "NODE_ENV",
];
const originalEnvironment = Object.fromEntries(
  keys.map((key) => [key, process.env[key]])
);
const password = "test-session-password-for-fixtures-only";
process.env.WORKOS_CLIENT_ID = "client_web123";
Reflect.deleteProperty(process.env, "WORKOS_API_KEY");
process.env.WORKOS_COOKIE_PASSWORD = password;
process.env.VITE_PUBLIC_WORKOS_REDIRECT_URI =
  "http://localhost:3142/app/callback";
Object.assign(process.env, { NODE_ENV: "development" });

const { withSession } = await import("../server/session");
const { workerResponse } = await import("../server/workerRoutes");
const { endSession } = await import("../server/requestSession");

const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
let keyPair: CryptoKeyPair;
let publicJwk: object;
beforeAll(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      keyPair = yield* Effect.promise(() =>
        crypto.subtle.generateKey(
          {
            ...algorithm,
            modulusLength: 2048,
            publicExponent: new Uint8Array([1, 0, 1]),
          },
          true,
          ["sign", "verify"]
        )
      );
      publicJwk = {
        ...(yield* Effect.promise(() =>
          crypto.subtle.exportKey("jwk", keyPair.publicKey)
        )),
        alg: "RS256",
        kid: "test-key",
        use: "sig",
      };
    })
  )
);

const part = (value: object) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

/** An access token as WorkOS signs it, ending `lifetime` seconds from now. */
const accessToken = Effect.fnUntraced(function* (
  name: string,
  lifetime: number
) {
  const now = Math.floor(Date.now() / 1000);
  const signed = `${part({ alg: "RS256", kid: "test-key" })}.${part({
    auth_time: now,
    exp: now + lifetime,
    iat: now - 300,
    jti: name,
    sid: "session_test",
    sub: "user_test",
  })}`;
  const signature = yield* Effect.promise(() =>
    crypto.subtle.sign(
      algorithm.name,
      keyPair.privateKey,
      new TextEncoder().encode(signed)
    )
  );
  return `${signed}.${Buffer.from(signature).toString("base64url")}`;
});

const user = {
  id: "user_test",
  email: "test@example.org",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

/** The cookie a browser that signed in earlier still holds. */
const sessionCookie = (token: string, refreshToken = "refresh_1") =>
  Effect.gen(function* () {
    return `wos-session=${encodeURIComponent(
      yield* Effect.promise(() =>
        sessionEncryption.sealData(
          { accessToken: token, refreshToken, user },
          { password, ttl: 0 }
        )
      )
    )}`;
  });

let renewals: string[] = [];
let renewed: string | null = null;
/** How WorkOS refuses while `renewed` is null. */
let refusal: () => Response;
beforeEach(() => {
  renewals = [];
  renewed = null;
  refusal = () => Response.json({ error: "invalid_grant" }, { status: 400 });
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === "https://api.workos.com/sso/jwks/client_web123") {
      return Promise.resolve(Response.json({ keys: [publicJwk] }));
    }
    if (url === "https://api.workos.com/user_management/authenticate") {
      const body = JSON.parse(String(init?.body)) as { refresh_token: string };
      renewals.push(body.refresh_token);
      return Promise.resolve(
        renewed === null
          ? refusal()
          : Response.json({
              access_token: renewed,
              refresh_token: "refresh_2",
              user: { object: "user", id: user.id, email: user.email },
            })
      );
    }
    throw new Error(`The session must not reach ${url}`);
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = originalFetch;
});

const ORIGIN = "http://localhost:3142";
const visit = (
  cookie: string,
  { path = "/app/", ...init }: RequestInit & { path?: string } = {}
) =>
  new Request(`${ORIGIN}${path}`, {
    ...init,
    headers: { cookie, ...(init.headers as Record<string, string>) },
  });

/** Answers as the Worker does: one of its own routes, or a page. */
const serve = (request: Request, page = () => new Response("page")) =>
  withSession(request, (session) =>
    workerResponse(request, { nonce: "", session }).pipe(
      Effect.map(
        Option.getOrElse(() => {
          const response = page();
          response.headers.set("x-user", session.auth.user?.id ?? "none");
          return response;
        })
      )
    )
  );

const cookieNamed = (response: Response, name: string) =>
  response.headers.getSetCookie().filter((c) => c.startsWith(`${name}=`));

const unsealed = (setCookie: string | undefined) =>
  Effect.promise(() =>
    sessionEncryption.unsealData<{
      accessToken: string;
      refreshToken: string;
    }>(decodeURIComponent(setCookie?.split(";")[0]?.split("=")[1] ?? ""), {
      password,
    })
  );

describe("a request's session", () => {
  it.live("a signed-in browser's cookie opens as it is", () =>
    Effect.gen(function* () {
      const cookie = yield* sessionCookie(yield* accessToken("held", 200));
      const response = yield* serve(visit(`${cookie}; teak_session_hint=1`));
      expect(response.headers.get("x-user")).toBe("user_test");
      expect(response.headers.getSetCookie()).toEqual([]);
      expect(renewals).toEqual([]);
    })
  );

  it.live(
    "an expired access token is renewed, and the browser keeps the new session",
    () =>
      Effect.gen(function* () {
        renewed = yield* accessToken("fresh", 300);
        const cookie = yield* sessionCookie(yield* accessToken("held", -60));
        const response = yield* serve(visit(cookie));
        expect(response.headers.get("x-user")).toBe("user_test");
        expect(renewals).toEqual(["refresh_1"]);
        const [saved] = cookieNamed(response, "wos-session");
        expect(saved).toContain(
          "Path=/; Max-Age=34560000; HttpOnly; SameSite=Lax"
        );
        expect(yield* unsealed(saved)).toMatchObject({
          accessToken: renewed,
          refreshToken: "refresh_2",
        });
        expect(cookieNamed(response, "teak_session_hint")).toHaveLength(1);
      })
  );

  it.live("a session WorkOS ended reads as signed out", () =>
    Effect.gen(function* () {
      const cookie = yield* sessionCookie(yield* accessToken("held", -60));
      const response = yield* serve(visit(`${cookie}; teak_session_hint=1`));
      expect(response.headers.get("x-user")).toBe("none");
      expect(cookieNamed(response, "wos-session")).toEqual([]);
      expect(cookieNamed(response, "teak_session_hint")[0]).toContain(
        "Max-Age=0"
      );
    })
  );

  it.live("a cookie nobody sealed reads as signed out", () =>
    Effect.gen(function* () {
      const response = yield* serve(visit("wos-session=forged"));
      expect(response.headers.get("x-user")).toBe("none");
    })
  );

  it.live("a page that sets the session itself has the last word", () =>
    Effect.gen(function* () {
      renewed = yield* accessToken("fresh", 300);
      const cookie = yield* sessionCookie(yield* accessToken("held", -60));
      const response = yield* serve(
        visit(cookie),
        () =>
          new Response(null, { headers: { "Set-Cookie": "wos-session=new" } })
      );
      expect(cookieNamed(response, "wos-session").at(-1)).toBe(
        "wos-session=new"
      );
    })
  );

  it.live(
    "signing out clears the session and its hint, and ends it at WorkOS",
    () =>
      Effect.gen(function* () {
        // Renewed on the way in: the cleared cookie must still come last.
        renewed = yield* accessToken("fresh", 300);
        const cookie = yield* sessionCookie(yield* accessToken("held", -60));
        const request = visit(`${cookie}; teak_session_hint=1`);
        const response = yield* withSession(request, (session) =>
          endSession(session, `${ORIGIN}/`).pipe(
            Effect.map((url) => Response.json({ url }))
          )
        );
        const url = new URL(
          ((yield* Effect.promise(() => response.json())) as { url: string })
            .url
        );
        expect(`${url.origin}${url.pathname}`).toBe(
          "https://api.workos.com/user_management/sessions/logout"
        );
        expect(Object.fromEntries(url.searchParams)).toEqual({
          return_to: `${ORIGIN}/`,
          session_id: "session_test",
        });
        expect(cookieNamed(response, "wos-session").at(-1)).toStartWith(
          "wos-session=; Path=/; Max-Age=0"
        );
        expect(cookieNamed(response, "teak_session_hint")[0]).toContain(
          "Max-Age=0"
        );
      })
  );
});

const ask = (cookie: string, headers: Record<string, string> = {}) =>
  serve(visit(cookie, { headers, method: "POST", path: SESSION_TOKEN_PATH }));

const tokenOf = (response: Response) => Effect.promise(() => response.json());

describe("the page's access token", () => {
  it.live("is renewed on request, with the session's cookie", () =>
    Effect.gen(function* () {
      renewed = yield* accessToken("fresh", 300);
      const cookie = yield* sessionCookie(yield* accessToken("held", 200));
      const response = yield* ask(cookie, { origin: ORIGIN });
      expect(yield* Effect.promise(() => response.json())).toEqual({
        token: renewed,
      });
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(renewals).toEqual(["refresh_1"]);
      const [saved] = cookieNamed(response, "wos-session");
      expect((yield* unsealed(saved)).refreshToken).toBe("refresh_2");
    })
  );

  it.live("rotates the session once when it had already ended", () =>
    Effect.gen(function* () {
      renewed = yield* accessToken("fresh", 300);
      const cookie = yield* sessionCookie(yield* accessToken("held", -60));
      expect(yield* tokenOf(yield* ask(cookie))).toEqual({ token: renewed });
      expect(renewals).toEqual(["refresh_1"]);
    })
  );

  it.live("is null when signed out", () =>
    Effect.gen(function* () {
      expect(yield* tokenOf(yield* ask(""))).toEqual({ token: null });
    })
  );

  it.live("is null once the session was ended elsewhere", () =>
    Effect.gen(function* () {
      const cookie = yield* sessionCookie(yield* accessToken("held", 200));
      const response = yield* ask(cookie);
      expect(yield* tokenOf(response)).toEqual({ token: null });
      expect(renewals).toEqual(["refresh_1"]);
      // Another tab may have signed in again, so its cookie is left alone.
      expect(cookieNamed(response, "wos-session")).toEqual([]);
    })
  );

  it.live("answers 503 when WorkOS fails for another reason", () =>
    Effect.gen(function* () {
      refusal = () =>
        Response.json({ error: "invalid_client" }, { status: 400 });
      const cookie = yield* sessionCookie(yield* accessToken("held", 200));
      const response = yield* ask(cookie);
      expect(response.status).toBe(503);
      expect(cookieNamed(response, "wos-session")).toEqual([]);
    })
  );

  it.live("isn't renewed for another origin's page", () =>
    Effect.gen(function* () {
      const cookie = yield* sessionCookie(yield* accessToken("held", 200));
      const response = yield* ask(cookie, { origin: "https://evil.example" });
      expect(response.status).toBe(403);
      expect(renewals).toEqual([]);
    })
  );
});

// Tabs open since before the Worker had its own token route.
describe("a page from before the session route", () => {
  // Seroval's JSON for `{ result }`, copied from the adapter's own answers.
  const resultOf = (value: object) => ({
    t: 10,
    i: 0,
    p: { k: ["result"], v: [value] },
    o: 0,
  });
  const call = Effect.fnUntraced(function* (
    method: string,
    id: string,
    cookie: string
  ) {
    const response = yield* serve(
      visit(cookie, { method, path: `/app/_serverFn/${id}` })
    );
    expect(response.headers.get("x-tss-serialized")).toBe("true");
    return yield* Effect.promise(() => response.json());
  });
  const GET_TOKEN =
    "d246129cf2583d101700c36ea8f96e5fb4a46e9a16287eb1d7c7195568ad8cd3";
  const RENEW_TOKEN =
    "23f6c82f0371f9f6f4053398f887ab9fb9f4e6b6ddc9cba69871c4386ece5bcd";
  const CHECK_SESSION =
    "60140991e1b982fb9aef50435e5c62f179441ba54864b12c67c4ddb36e857935";

  it.live("still gets and renews its token", () =>
    Effect.gen(function* () {
      renewed = yield* accessToken("fresh", 300);
      const held = yield* accessToken("held", 200);
      const cookie = yield* sessionCookie(held);
      expect(yield* call("GET", GET_TOKEN, cookie)).toEqual(
        resultOf({ t: 1, s: held })
      );
      expect(yield* call("GET", CHECK_SESSION, cookie)).toEqual(
        resultOf({ t: 2, s: 2 })
      );
      expect(yield* call("POST", RENEW_TOKEN, cookie)).toEqual(
        resultOf({ t: 1, s: renewed })
      );
    })
  );

  it.live("learns that it's signed out", () =>
    Effect.gen(function* () {
      expect(yield* call("GET", GET_TOKEN, "")).toEqual(
        resultOf({ t: 2, s: 1 })
      );
      expect(yield* call("GET", CHECK_SESSION, "")).toEqual(
        resultOf({ t: 2, s: 3 })
      );
    })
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
