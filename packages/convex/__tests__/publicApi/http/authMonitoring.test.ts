import {
  afterEach,
  beforeEach,
  describe,
  expect,
  mock,
  spyOn,
  test,
} from "bun:test";
import { type FunctionReference, getFunctionName } from "convex/server";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { internal } from "../../../_generated/api";
import {
  chargeAuthorizedCall,
  withAuthorizedUser,
} from "../../../publicApi/http/auth";
import { publicApiV1 } from "../../../publicApi/http/router";
import type { TeakUserId } from "../../../securitySessions";
import { asFetch, mockActionCtx } from "../../helpers/convex.test-utils";
import { runHandler } from "../../helpers/publicApiHttp.test-utils";
import { withMappedOwner } from "../../helpers/session.test-utils";

// The MCP transport's check of a bearer: no charge, the MCP audience.
const gateCheck = async (
  ctx: Parameters<typeof withAuthorizedUser>[0],
  req: Request
) => {
  const auth = await withAuthorizedUser(ctx, req, {
    chargeRateLimit: false,
    resource: "mcp",
  });
  return "error" in auth ? auth.error : null;
};

const VALIDATE_KEY = getFunctionName(internal.apiKeys.validateUserApiKey);
const INVALID_AUTH_LIMIT = getFunctionName(
  internal.publicApi.cards.consumeInvalidApiAuthLimit
);
const API_KEY =
  "teakapi_secret_live_a1b2c3d4_ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff";
const VALID_KEY = {
  keyId: "key_1",
  userId: "user_1",
  access: "full_access",
  source: "component",
  rateLimitKey: "component:key_1",
  rateLimit: { ok: true },
};

const base64url = (value: unknown) =>
  btoa(JSON.stringify(value))
    .replace(/[=]+$/u, "")
    .replace(/\+/gu, "-")
    .replace(/\//gu, "_");
const connectToken = (exp: number) =>
  `${base64url({ alg: "RS256", kid: "k1" })}.${base64url({ exp, sub: "user_x" })}.c2ln`;

const request = (token?: string, path = "/v1/cards") =>
  new Request(`https://api.teakvault.com${path}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });

const backend = (answers: Record<string, unknown>) =>
  mockActionCtx(
    withMappedOwner({
      runMutation: mock((ref: FunctionReference<"mutation">) => {
        const name = getFunctionName(ref);
        if (!(name in answers)) {
          return Promise.reject(new Error(`unexpected mutation ${name}`));
        }
        const answer = answers[name];
        return answer instanceof Error
          ? Promise.reject(answer)
          : Promise.resolve(answer);
      }),
      runQuery: mock(async () => null),
    })
  );

const rejection = (auth: Awaited<ReturnType<typeof withAuthorizedUser>>) => {
  if (!("error" in auth)) {
    throw new Error("expected the request to be refused");
  }
  return auth.error;
};

const env = { ...process.env };
let log: ReturnType<typeof spyOn>;
const outcomes = () =>
  log.mock.calls
    .filter((call: unknown[]) => call[0] === "public_api_auth_outcome")
    .map((call: unknown[]) => call[1]);

beforeEach(() => {
  log = spyOn(console, "log").mockImplementation(() => undefined);
});
afterEach(() => {
  log.mockRestore();
  for (const key of ["WORKOS_AUTHKIT_DOMAIN"]) {
    if (env[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = env[key];
    }
  }
});

describe("public API auth outcomes", () => {
  test("missing bearer is logged as missing with the unchanged 401", async () => {
    const auth = await withAuthorizedUser(backend({}), request());
    expect(rejection(auth).status).toBe(401);
    expect((await rejection(auth).json()).code).toBe("UNAUTHORIZED");
    expect(outcomes()).toEqual([
      {
        surface: "rest",
        check: "request",
        status: 401,
        credential: "missing",
        reason: "missing_bearer",
      },
    ]);
  });

  test("malformed bearer still charges the shared invalid-auth bucket", async () => {
    const ctx = backend({
      [INVALID_AUTH_LIMIT]: {
        ok: true,
      },
    });
    const auth = await withAuthorizedUser(ctx, request("garbage"));
    expect(rejection(auth).status).toBe(401);
    expect(ctx.runMutation).toHaveBeenCalledTimes(1);
    expect(outcomes()[0]).toMatchObject({
      credential: "malformed",
      reason: "malformed_credential",
    });
  });

  test("a revoked API key is an invalid credential", async () => {
    const auth = await withAuthorizedUser(
      backend({
        [VALIDATE_KEY]: null,
        [INVALID_AUTH_LIMIT]: {
          ok: true,
        },
      }),
      request(API_KEY)
    );
    expect(rejection(auth).status).toBe(401);
    expect(outcomes()[0]).toMatchObject({
      credential: "api_key",
      reason: "invalid_credential",
    });
  });

  test("an exhausted invalid-auth bucket keeps its 429", async () => {
    const auth = await withAuthorizedUser(
      backend({
        [VALIDATE_KEY]: null,
        [INVALID_AUTH_LIMIT]: {
          ok: false,
          retryAt: Date.now() + 5000,
        },
      }),
      request(API_KEY)
    );
    expect(rejection(auth).status).toBe(429);
    expect(outcomes()[0]).toMatchObject({
      status: 429,
      reason: "invalid_auth_rate_limited",
    });
  });

  test("a valid key over its own rate limit keeps its 429", async () => {
    const auth = await withAuthorizedUser(
      backend({
        [VALIDATE_KEY]: {
          ...VALID_KEY,
          rateLimit: { ok: false, retryAt: Date.now() + 5000 },
        },
      }),
      request(API_KEY)
    );
    expect(rejection(auth).status).toBe(429);
    expect(outcomes()[0]).toMatchObject({
      status: 429,
      reason: "rate_limited",
    });
  });

  test("a recently validated key is checked read-only when nothing is charged here", async () => {
    const READ_KEY = getFunctionName(internal.apiKeys.readValidatedApiKey);
    const runMutation = mock(() =>
      Promise.reject(new Error("no mutation expected"))
    );
    const runQuery = mock((ref: FunctionReference<"query">) =>
      Promise.resolve(
        getFunctionName(ref) === READ_KEY
          ? {
              keyId: "key_1",
              userId: "user_1",
              access: "full_access",
              rateLimitKey: "component:key_1",
            }
          : null
      )
    );

    const error = await gateCheck(
      mockActionCtx({ runMutation, runQuery }),
      request(API_KEY, "/mcp")
    );

    expect(error).toBeNull();
    expect(runMutation).not.toHaveBeenCalled();
    expect(
      runQuery.mock.calls.map(([ref]) =>
        getFunctionName(ref as FunctionReference<"query">)
      )
    ).toEqual([READ_KEY]);
  });

  test("an MCP tool call refused by its own charge is logged as rate limited", async () => {
    const refused = await chargeAuthorizedCall(
      mockActionCtx({
        runMutation: mock().mockResolvedValue({ ok: false, retryAt: 1 }),
        runQuery: mock(),
      }),
      request(API_KEY, "/mcp"),
      {
        access: "full_access",
        keyId: "key_1",
        rateLimitKey: "component:key_1",
        userId: "user_1" as TeakUserId,
      }
    );

    expect(refused?.status).toBe(429);
    expect(outcomes()).toEqual([
      {
        surface: "mcp",
        check: "request",
        status: 429,
        credential: "api_key",
        reason: "rate_limited",
      },
    ]);
  });

  test("the MCP transport gate is logged once as a gate check", async () => {
    const error = await gateCheck(
      backend({ [VALIDATE_KEY]: VALID_KEY }),
      request(API_KEY, "/mcp")
    );
    expect(error).toBeNull();
    expect(outcomes()).toEqual([
      {
        surface: "mcp",
        check: "gate",
        status: 200,
        credential: "api_key",
        reason: "ok",
      },
    ]);
  });

  test.each([
    [
      "an unreachable JWKS",
      () => Promise.reject(new Error("offline")),
      Date.now() / 1000 + 60,
      "jwks_unavailable",
    ],
    [
      "an unsigned expired token",
      () => Promise.resolve(Response.json({ keys: [] })),
      Date.now() / 1000 - 60,
      "invalid_token",
    ],
    [
      "an unverifiable token",
      () => Promise.resolve(Response.json({ keys: [] })),
      Date.now() / 1000 + 60,
      "invalid_token",
    ],
  ])(
    "a Connect token rejected for %s keeps the same 401",
    async (_name, fetchImpl, exp, reason) => {
      process.env.WORKOS_AUTHKIT_DOMAIN = `https://${reason.replace(/_/gu, "-")}.auth.example.com`;
      const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
        asFetch(fetchImpl)
      );
      try {
        const auth = await withAuthorizedUser(
          backend({ [INVALID_AUTH_LIMIT]: { ok: true } }),
          request(connectToken(Math.floor(exp)))
        );
        expect(rejection(auth).status).toBe(401);
        expect((await rejection(auth).json()).error).toBe(
          "Invalid or expired access token"
        );
        expect(outcomes()[0]).toMatchObject({
          credential: "workos_connect",
          reason,
        });
      } finally {
        fetchSpy.mockRestore();
      }
    }
  );

  test("a correctly signed expired Connect token is logged as expired", async () => {
    const issuer = "https://expired-token.auth.example.com";
    process.env.WORKOS_AUTHKIT_DOMAIN = issuer;
    const keys = await generateKeyPair("RS256", { extractable: true });
    const jwk = await exportJWK(keys.publicKey);
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
      asFetch(() =>
        Promise.resolve(
          Response.json({ keys: [{ ...jwk, kid: "k1", alg: "RS256" }] })
        )
      )
    );
    const now = Math.floor(Date.now() / 1000);
    const token = await new SignJWT({
      iss: issuer,
      aud: "https://teakvault.com/api",
      sub: "user_x",
      sid: "app_consent_x",
      client_id: "client_x",
      scope: "openid profile email offline_access",
      iat: now - 600,
      exp: now - 300,
    })
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .sign(keys.privateKey);
    try {
      const auth = await withAuthorizedUser(
        backend({ [INVALID_AUTH_LIMIT]: { ok: true } }),
        request(token)
      );
      expect(rejection(auth).status).toBe(401);
      expect(outcomes()[0]).toMatchObject({
        credential: "workos_connect",
        reason: "expired_token",
      });

      // Junk credentials from anyone can empty the shared invalid-auth
      // bucket; a signed token that only expired still gets its 401, so the
      // client refreshes it.
      const flooded = await withAuthorizedUser(
        backend({
          [INVALID_AUTH_LIMIT]: {
            ok: false,
            retryAt: Date.now() + 5000,
          },
        }),
        request(token)
      );
      expect(rejection(flooded).status).toBe(401);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  test.each([
    [
      "a missing AuthKit issuer",
      () => {
        delete process.env.WORKOS_AUTHKIT_DOMAIN;
      },
      {},
      connectToken(Math.floor(Date.now() / 1000) + 60),
      500,
      "issuer_unconfigured",
    ],
    [
      "a validator that throws",
      () => undefined,
      {
        [VALIDATE_KEY]: new Error("db down"),
      },
      API_KEY,
      500,
      "internal_error",
    ],
    [
      "per-key limiter contention",
      () => undefined,
      {
        [VALIDATE_KEY]: new Error(
          'Documents read from or written to the "rateLimits" table changed while this mutation was being run and on every subsequent retry'
        ),
      },
      API_KEY,
      429,
      "rate_limit_contention",
    ],
  ])(
    "%s keeps its response and names the reason",
    async (_name, setup, answers, token, status, reason) => {
      setup();
      const auth = await withAuthorizedUser(backend(answers), request(token));
      expect(rejection(auth).status).toBe(status);
      expect(outcomes()[0]).toMatchObject({ status, reason });
    }
  );

  test("a legitimate REST request is unchanged and logs no credential", async () => {
    const query = mock().mockResolvedValue({
      itemCursors: [],
      items: [],
      nextCursor: null,
      scannedRows: 0,
    });
    const response = await runHandler(
      publicApiV1,
      {
        runMutation: mock().mockResolvedValueOnce(VALID_KEY),
        runQuery: query,
      },
      request(API_KEY)
    );
    expect(response.status).toBe(200);
    expect(outcomes()).toEqual([
      {
        surface: "rest",
        check: "request",
        status: 200,
        credential: "api_key",
        reason: "ok",
      },
    ]);
    expect(JSON.stringify(log.mock.calls)).not.toContain("teakapi_");
  });

  test("a broken log sink never changes the response", async () => {
    log.mockImplementation(() => {
      throw new Error("log sink down");
    });
    const auth = await withAuthorizedUser(
      backend({
        [VALIDATE_KEY]: VALID_KEY,
      }),
      request(API_KEY)
    );
    expect(auth).toMatchObject({
      validated: { keyId: "key_1", userId: "user_1" },
    });
  });
});
