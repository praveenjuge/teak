import { afterEach, describe, expect, test } from "bun:test";
import { it, runTest } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import {
  type AuthDiscovery,
  createConnectAuthorizeUrl,
  createPkceChallenge,
  disconnectConnectGrant,
  fetchConnectOwnerId,
  randomBase64Url,
  requestConnectTokens,
} from "./index";

const auth: AuthDiscovery = {
  issuer: "https://auth.example",
  authorizationEndpoint: "https://auth.example/oauth2/authorize",
  tokenEndpoint: "https://auth.example/oauth2/token",
  resource: "https://teakvault.com/mcp",
  clients: {
    cli: "client_CLI",
    raycast: "client_RAYCAST",
    chrome: "client_CHROME",
    firefox: "client_FIREFOX",
  },
};

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

const transport = (respond: (url: string, init: RequestInit) => Response) => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const call = { url: String(input), init: init ?? {} };
    calls.push(call);
    return Promise.resolve(respond(call.url, call.init));
  }) as typeof fetch;
  return calls;
};

const refreshGrant = { grant_type: "refresh_token", refresh_token: "refresh" };

describe("PKCE", () => {
  it.live("derives the RFC 7636 appendix B S256 challenge", () =>
    Effect.gen(function* () {
      expect(
        yield* Effect.promise(() =>
          createPkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")
        )
      ).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
    })
  );

  test("random verifiers are unpadded base64url of the requested entropy", () => {
    const first = randomBase64Url(32);
    expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(randomBase64Url(24)).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(randomBase64Url(32)).not.toBe(first);
  });
});

test("authorize URL requests a refresh-capable API grant with S256 PKCE", () => {
  const url = createConnectAuthorizeUrl(
    { ...auth, authorizationEndpoint: `${auth.authorizationEndpoint}?org=1` },
    {
      clientId: "client_CHROME",
      codeChallenge: "challenge",
      redirectUri: "https://extension.example/oauth/callback",
      state: "state",
    }
  );
  expect(`${url.origin}${url.pathname}`).toBe(auth.authorizationEndpoint);
  expect(Object.fromEntries(url.searchParams)).toEqual({
    org: "1",
    response_type: "code",
    client_id: "client_CHROME",
    resource: "https://teakvault.com/api",
    redirect_uri: "https://extension.example/oauth/callback",
    code_challenge: "challenge",
    code_challenge_method: "S256",
    scope: "openid profile email offline_access",
    state: "state",
  });
});

test("authorize URL requests the API sibling of a deployment's own resource", () => {
  const url = createConnectAuthorizeUrl(
    { ...auth, resource: "https://teak.example.com/mcp" },
    {
      clientId: "client_CLI",
      codeChallenge: "challenge",
      redirectUri: "http://127.0.0.1:4000/callback",
      state: "state",
    }
  );
  expect(url.searchParams.get("resource")).toBe("https://teak.example.com/api");
});

describe("token requests", () => {
  it.live(
    "posts the grant for the API resource without cookies or redirects",
    () =>
      Effect.gen(function* () {
        const calls = transport(() =>
          Response.json({
            access_token: "access",
            refresh_token: "rotated",
            expires_in: 300,
          })
        );
        const before = Date.now();
        const result = yield* Effect.promise(() =>
          requestConnectTokens(auth, {
            clientId: "client_CLI",
            grant: refreshGrant,
          })
        );
        expect(result.ok && result.tokens).toMatchObject({
          accessToken: "access",
          refreshToken: "rotated",
          expiresIn: 300,
        });
        const expiresAt = result.ok ? result.tokens.expiresAt : 0;
        expect(expiresAt).toBeGreaterThanOrEqual(before + 300_000);
        expect(expiresAt).toBeLessThanOrEqual(Date.now() + 300_000);
        expect(calls).toHaveLength(1);
        const [call] = calls;
        expect(call?.url).toBe(auth.tokenEndpoint);
        expect(call?.init).toMatchObject({
          method: "POST",
          credentials: "omit",
          redirect: "error",
        });
        expect(call?.init.signal).toBeInstanceOf(AbortSignal);
        expect(new Headers(call?.init.headers).get("Content-Type")).toBe(
          "application/x-www-form-urlencoded"
        );
        expect(
          Object.fromEntries(new URLSearchParams(String(call?.init.body)))
        ).toEqual({
          grant_type: "refresh_token",
          refresh_token: "refresh",
          client_id: "client_CLI",
          resource: "https://teakvault.com/api",
        });
      })
  );

  test.each([
    [400, '{"error":"invalid_grant"}', refreshGrant, "refresh_token_rejected"],
    [
      401,
      '{"error":"invalid_refresh_token"}',
      refreshGrant,
      "refresh_token_rejected",
    ],
    [
      401,
      '{"code":"invalid_refresh_token"}',
      refreshGrant,
      "refresh_token_rejected",
    ],
    [401, '{"error":"invalid_client"}', refreshGrant, "client_rejected"],
    [400, '{"error":"unauthorized_client"}', refreshGrant, "client_rejected"],
    [
      401,
      '{"error":"invalid_client"}',
      { grant_type: "authorization_code" },
      "client_rejected",
    ],
    [401, "", refreshGrant, "rejected"],
    [400, "not-json", refreshGrant, "rejected"],
    [
      400,
      '{"error":"invalid_grant"}',
      { grant_type: "authorization_code" },
      "rejected",
    ],
    [503, '{"error":"invalid_grant"}', refreshGrant, "failed"],
    [302, "", refreshGrant, "failed"],
  ] as const)(
    "classifies HTTP%i %s for %o as %s",
    (status, body, grant, reason) =>
      runTest(
        Effect.gen(function* () {
          transport(() => new Response(body, { status }));
          expect(
            yield* Effect.promise(() =>
              requestConnectTokens(auth, { clientId: "client_CLI", grant })
            )
          ).toEqual({ ok: false, reason, status });
        })
      )
  );

  it.live("keeps the sent refresh token when a refresh response omits it", () =>
    Effect.gen(function* () {
      transport(() =>
        Response.json({ access_token: "access", expires_in: 60 })
      );
      const result = yield* Effect.promise(() =>
        requestConnectTokens(auth, {
          clientId: "client_CLI",
          grant: refreshGrant,
        })
      );
      expect(result.ok && result.tokens).toMatchObject({
        accessToken: "access",
        refreshToken: "refresh",
        expiresIn: 60,
      });
    })
  );

  it.live("requires a refresh token from an authorization code exchange", () =>
    Effect.gen(function* () {
      transport(() =>
        Response.json({ access_token: "access", expires_in: 60 })
      );
      expect(
        yield* Effect.promise(() =>
          requestConnectTokens(auth, {
            clientId: "client_CLI",
            grant: { grant_type: "authorization_code", code: "code" },
          })
        )
      ).toEqual({ ok: false, reason: "invalid_response", status: 200 });
    })
  );

  test.each([
    ["missing access token", { refresh_token: "r", expires_in: 60 }],
    [
      "empty refresh token",
      { access_token: "a", refresh_token: "", expires_in: 60 },
    ],
    [
      "string lifetime",
      { access_token: "a", refresh_token: "r", expires_in: "60" },
    ],
    ["zero lifetime", { access_token: "a", refresh_token: "r", expires_in: 0 }],
    [
      "fractional lifetime",
      { access_token: "a", refresh_token: "r", expires_in: 1.5 },
    ],
    [
      "lifetime over a year",
      {
        access_token: "a",
        refresh_token: "r",
        expires_in: 365 * 24 * 3600 + 1,
      },
    ],
    [
      "array payload",
      [{ access_token: "a", refresh_token: "r", expires_in: 60 }],
    ],
    ["malformed JSON", "{"],
    [
      "oversized payload",
      { access_token: "a".repeat(70_000), refresh_token: "r", expires_in: 60 },
    ],
  ])(
    "rejects a 2xx token response with %s",
    (_name: string, payload: unknown) =>
      runTest(
        Effect.gen(function* () {
          transport(
            () =>
              new Response(
                typeof payload === "string" ? payload : JSON.stringify(payload)
              )
          );
          expect(
            yield* Effect.promise(() =>
              requestConnectTokens(auth, {
                clientId: "client_CLI",
                grant: refreshGrant,
              })
            )
          ).toEqual({ ok: false, reason: "invalid_response", status: 200 });
        })
      )
  );

  test.each([
    ["http://auth.example/oauth2/token", true],
    ["https://169.254.169.254/token", true],
    ["https://user:secret@auth.example/token", true],
    ["http://localhost:7500/token", false],
  ])(
    "never sends credentials to unsafe endpoint %s (local=%p)",
    (tokenEndpoint: string, local: boolean) =>
      runTest(
        Effect.gen(function* () {
          const calls = transport(() => new Response(null, { status: 204 }));
          yield* Effect.promise(() =>
            expect(
              requestConnectTokens(
                { ...auth, tokenEndpoint },
                { clientId: "client_CLI", grant: refreshGrant, local }
              )
            ).rejects.toThrow("Unsafe OAuth discovery URL")
          );
          expect(calls).toHaveLength(0);
        })
      )
  );
});

describe("disconnect", () => {
  test.each([
    ["https://teak.example", "https://teak.example/v1/oauth/disconnect"],
    [
      "https://teak.example/api/",
      "https://teak.example/api/v1/oauth/disconnect",
    ],
    [
      "https://teak.example/api/v1",
      "https://teak.example/api/v1/oauth/disconnect",
    ],
  ])("confirms only an exact 204 from %s", (apiUrl: string, endpoint: string) =>
    runTest(
      Effect.gen(function* () {
        const calls = transport(() => new Response(null, { status: 204 }));
        expect(
          yield* Effect.promise(() => disconnectConnectGrant(apiUrl, "access"))
        ).toBe("disconnected");
        expect(calls).toHaveLength(1);
        expect(calls[0]?.url).toBe(endpoint);
        expect(calls[0]?.init).toMatchObject({
          method: "POST",
          credentials: "omit",
          redirect: "error",
        });
        expect(calls[0]?.init.body).toBeUndefined();
        expect(new Headers(calls[0]?.init.headers).get("Authorization")).toBe(
          "Bearer access"
        );
      })
    )
  );

  test.each([200, 302, 503])(
    "treats HTTP%i as unconfirmed without refreshing",
    (status: number) =>
      runTest(
        Effect.gen(function* () {
          let refreshed = false;
          transport(() => new Response(null, { status }));
          expect(
            yield* Effect.promise(() =>
              disconnectConnectGrant("https://teak.example", "access", {
                refreshAccessToken: () => {
                  refreshed = true;
                  return Promise.resolve("renewed");
                },
              })
            )
          ).toBe("unconfirmed");
          expect(refreshed).toBe(false);
        })
      )
  );

  test.each([
    [204, "disconnected"],
    [401, "unconfirmed"],
  ] as const)(
    "refreshes once after a 401 and retries with the renewed token (retry HTTP%i)",
    (retryStatus, outcome) =>
      runTest(
        Effect.gen(function* () {
          let refreshes = 0;
          const calls = transport((_url, init) =>
            new Headers(init.headers).get("Authorization") === "Bearer access"
              ? new Response(null, { status: 401 })
              : new Response(null, { status: retryStatus })
          );
          expect(
            yield* Effect.promise(() =>
              disconnectConnectGrant("https://teak.example", "access", {
                refreshAccessToken: () => {
                  refreshes++;
                  return Promise.resolve("renewed");
                },
              })
            )
          ).toBe(outcome);
          expect(refreshes).toBe(1);
          expect(
            calls.map((call) =>
              new Headers(call.init.headers).get("Authorization")
            )
          ).toEqual(["Bearer access", "Bearer renewed"]);
        })
      )
  );

  it.live("stops after a 401 when the refresh credential is rejected", () =>
    Effect.gen(function* () {
      const calls = transport(() => new Response(null, { status: 401 }));
      expect(
        yield* Effect.promise(() =>
          disconnectConnectGrant("https://teak.example", "access", {
            refreshAccessToken: () => Promise.resolve(null),
          })
        )
      ).toBe("refresh_rejected");
      expect(calls).toHaveLength(1);
    })
  );

  it.live("a 401 without a refresh path is unconfirmed", () =>
    Effect.gen(function* () {
      transport(() => new Response(null, { status: 401 }));
      expect(
        yield* Effect.promise(() =>
          disconnectConnectGrant("https://teak.example", "access")
        )
      ).toBe("unconfirmed");
    })
  );

  it.live("allows a loopback API only for local development", () =>
    Effect.gen(function* () {
      const calls = transport(() => new Response(null, { status: 204 }));
      yield* Effect.promise(() =>
        expect(
          disconnectConnectGrant("http://localhost:3211", "access")
        ).rejects.toThrow("Unsafe OAuth discovery URL")
      );
      expect(calls).toHaveLength(0);
      expect(
        yield* Effect.promise(() =>
          disconnectConnectGrant("http://localhost:3211", "access", {
            local: true,
          })
        )
      ).toBe("disconnected");
    })
  );
});

describe("owner binding", () => {
  it.live("returns the account that owns the access token", () =>
    Effect.gen(function* () {
      const calls = transport(() =>
        Response.json({ data: { id: "user_1", email: "owner@example.com" } })
      );
      expect(
        yield* Effect.promise(() =>
          fetchConnectOwnerId("https://teak.example/api", "access")
        )
      ).toBe("user_1");
      expect(calls[0]?.url).toBe("https://teak.example/api/v1/me");
      expect(calls[0]?.init).toMatchObject({
        credentials: "omit",
        redirect: "error",
      });
      expect(new Headers(calls[0]?.init.headers).get("Authorization")).toBe(
        "Bearer access"
      );
    })
  );

  test.each([
    [
      "an unauthorized response",
      () => Response.json({ data: { id: "user_1" } }, { status: 401 }),
    ],
    ["malformed JSON", () => new Response("not json")],
    ["a missing id", () => Response.json({ data: {} })],
    ["an empty id", () => Response.json({ data: { id: "" } })],
    ["a numeric id", () => Response.json({ data: { id: 1 } })],
  ])("confirms no owner for %s", (_name: string, respond: () => Response) =>
    runTest(
      Effect.gen(function* () {
        transport(respond);
        expect(
          yield* Effect.promise(() =>
            fetchConnectOwnerId("https://teak.example", "access")
          )
        ).toBeNull();
      })
    )
  );
});
