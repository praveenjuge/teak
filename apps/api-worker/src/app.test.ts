import { describe, expect, test } from "bun:test";
import { createApp } from "./app";
import type { Env } from "./env";
import { GLOBAL_MIGRATIONS } from "./health";
import { CLIENT_ID, fakeAuthKit, SESSION_ID, USER_ID } from "./test/authKit";
import { VAULT_MIGRATIONS } from "./vault/userVault";

const authKit = await fakeAuthKit();

interface Stubs {
  core?: () => Promise<Response>;
  d1Migrations?: () => Promise<number>;
  vaultMigrations?: () => Promise<number>;
}

const vaultNames: string[] = [];

// Each binding answers the way the real one does for the call teak-api makes.
const stubEnv = ({
  core = async () => Response.json({ ok: true }),
  d1Migrations = async () => GLOBAL_MIGRATIONS,
  vaultMigrations = async () => VAULT_MIGRATIONS,
}: Stubs = {}): Env => {
  const env = {
    WORKOS_CLIENT_ID: CLIENT_ID,
    GLOBAL_DB: {
      prepare: () => ({
        first: async () => ({ applied: await d1Migrations() }),
      }),
    },
    USER_VAULT: {
      getByName: (name: string) => {
        vaultNames.push(name);
        return { appliedMigrations: vaultMigrations };
      },
    },
    CORE: { fetch: core },
  };
  return env as unknown as Env;
};

const app = createApp({ keySet: () => authKit.keySet });
const get = (path: string, env: Env, headers: HeadersInit = {}) =>
  app.request(path, { headers }, env);

describe("GET /v1/healthz", () => {
  test("answers 200 when every check passes", async () => {
    const response = await get("/v1/healthz", stubEnv());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      service: "teak-api",
      ok: true,
      checks: {
        global: { ok: true, migrations: GLOBAL_MIGRATIONS },
        vault: { ok: true, migrations: VAULT_MIGRATIONS },
        core: { ok: true },
      },
    });
  });

  test("wakes a probe vault no user can own", async () => {
    vaultNames.length = 0;
    await get("/v1/healthz", stubEnv());
    expect(vaultNames).toEqual(["__healthz__"]);
  });

  test("passes a database a newer Worker migrated further", async () => {
    const response = await get(
      "/v1/healthz",
      stubEnv({
        d1Migrations: async () => GLOBAL_MIGRATIONS + 1,
        vaultMigrations: async () => VAULT_MIGRATIONS + 1,
      })
    );
    expect(response.status).toBe(200);
  });

  test("gives the Core Worker 5 seconds to answer", async () => {
    let signal: AbortSignal | undefined;
    const core = {
      fetch: (_: string, init?: RequestInit) => {
        signal = init?.signal ?? undefined;
        return Promise.resolve(Response.json({ ok: true }));
      },
    };
    await get("/v1/healthz", { ...stubEnv(), CORE: core } as unknown as Env);
    expect(signal).toBeInstanceOf(AbortSignal);
  });

  test("answers 200 with the Core Worker unbound", async () => {
    const env = { ...stubEnv(), CORE: undefined };
    const response = await get("/v1/healthz", env);
    expect(response.status).toBe(200);
    expect((await response.json()).checks.core).toEqual({
      ok: null,
      reason: "not bound",
    });
  });

  test("answers 503 naming the failed check", async () => {
    const cases: [Stubs, string, unknown][] = [
      [
        { d1Migrations: async () => 0 },
        "global",
        { ok: false, error: `applied 0 of ${GLOBAL_MIGRATIONS} migrations` },
      ],
      [
        {
          d1Migrations: () => Promise.reject(new Error("no such table")),
        },
        "global",
        { ok: false, error: "unreachable" },
      ],
      [
        { vaultMigrations: async () => 0 },
        "vault",
        { ok: false, error: `applied 0 of ${VAULT_MIGRATIONS} migrations` },
      ],
      [
        { core: async () => new Response(null, { status: 503 }) },
        "core",
        { ok: false, error: "answered 503" },
      ],
      [
        { core: () => Promise.reject(new Error("connection refused")) },
        "core",
        { ok: false, error: "unreachable" },
      ],
    ];
    for (const [stubs, check, expected] of cases) {
      const response = await get("/v1/healthz", stubEnv(stubs));
      expect(response.status).toBe(503);
      const body = await response.json();
      expect(body.ok).toBe(false);
      expect(body.checks[check]).toEqual(expected);
    }
  });
});

describe("GET /app/session", () => {
  test("answers the caller of a valid AuthKit session token", async () => {
    const response = await get("/app/session", stubEnv(), {
      Authorization: `Bearer ${await authKit.sign()}`,
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      workosUserId: USER_ID,
      sessionId: SESSION_ID,
      emailVerified: true,
    });
  });

  test("answers 401 without a valid token", async () => {
    const expired = await authKit.sign({}, { expiresIn: "-1s" });
    for (const headers of [
      {},
      { Authorization: "Bearer aaa.bbb.ccc" },
      { Authorization: `Bearer ${expired}` },
      { Authorization: `Basic ${btoa("user:pass")}` },
    ]) {
      const response = await get("/app/session", stubEnv(), headers);
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({
        code: "UNAUTHENTICATED",
        error: "Sign in to use this route",
      });
    }
  });

  test("answers 503 when WorkOS's keys can't be read", async () => {
    const unreachable = createApp({
      keySet: () => () => Promise.reject(new Error("fetch failed")),
    });
    const response = await unreachable.request(
      "/app/session",
      { headers: { Authorization: `Bearer ${await authKit.sign()}` } },
      stubEnv()
    );
    expect(response.status).toBe(503);
    expect((await response.json()).code).toBe("UNAVAILABLE");
  });
});

describe("routes", () => {
  test("serves its OpenAPI document", async () => {
    const response = await get("/v1/openapi.json", stubEnv());
    const document = await response.json();
    expect(document.openapi).toBe("3.1.0");
    expect(Object.keys(document.paths).sort()).toEqual([
      "/app/session",
      "/v1/healthz",
    ]);
  });

  test("lets no cache keep an answer", async () => {
    const token = await authKit.sign();
    for (const [path, headers] of [
      ["/v1/healthz", {}],
      ["/app/session", { Authorization: `Bearer ${token}` }],
      ["/app/session", {}],
    ] as const) {
      const response = await get(path, stubEnv(), headers);
      expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    }
  });

  test("answers 404 for an unknown route", async () => {
    for (const path of ["/v1/nope", "/nope"]) {
      const response = await get(path, stubEnv());
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({
        code: "NOT_FOUND",
        error: "No such route",
      });
    }
  });

  test("refuses a /v1 read with a credential that isn't an API key", async () => {
    const response = await get("/v1/cards", stubEnv(), {
      Authorization: "Bearer teak_sk_test",
    });
    expect(response.status).toBe(401);
    expect((await response.json()).code).toBe("INVALID_API_KEY");
  });
});
