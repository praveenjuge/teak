import { describe, expect, it } from "@teak/effect-test";
import { Effect } from "effect";
import { FilesOpError } from "../protocol";
import { createApp } from "./app";
import type { Env } from "./env";
import { GLOBAL_MIGRATIONS } from "./health";
import { CLIENT_ID, fakeAuthKit, SESSION_ID, USER_ID } from "./test/authKit";
import { unreadableKeySet } from "./test/jwtKit";
import { VAULT_MIGRATIONS } from "./vault/userVault";

const authKit = await Effect.runPromise(fakeAuthKit());

interface Stubs {
  core?: () => Promise<unknown>;
  d1Migrations?: () => Promise<number>;
  vaultMigrations?: () => Promise<number>;
}

const vaultNames: string[] = [];

const stubEnv = ({
  core = () => Promise.resolve({ ai: true }),
  d1Migrations = () => Promise.resolve(GLOBAL_MIGRATIONS),
  vaultMigrations = () => Promise.resolve(VAULT_MIGRATIONS),
}: Stubs = {}): Env => {
  const env = {
    WORKOS_CLIENT_ID: CLIENT_ID,
    GLOBAL_DB: {
      prepare: () => {
        const statement = {
          bind: () => statement,
          all: () =>
            Effect.runPromise(
              Effect.gen(function* () {
                return {
                  results: [
                    { applied: yield* Effect.promise(() => d1Migrations()) },
                  ],
                  success: true,
                };
              })
            ),
        };
        return statement;
      },
    },
    USER_VAULT: {
      getByName: (name: string) => {
        vaultNames.push(name);
        return { appliedMigrations: vaultMigrations };
      },
    },
    CORE: { capabilities: core },
  };
  return env as unknown as Env;
};

const app = createApp({ keySet: () => authKit.keySet });
const get = (path: string, env: Env, headers: HeadersInit = {}) =>
  Effect.promise(() => app.request(path, { headers }, env));

describe("GET /v1/healthz", () => {
  it.live("answers 200 when every check passes", () =>
    Effect.gen(function* () {
      const response = yield* get("/v1/healthz", stubEnv());
      expect(response.status).toBe(200);
      expect(yield* Effect.promise(() => response.json())).toEqual({
        service: "teak-backend",
        ok: true,
        checks: {
          global: { ok: true, migrations: GLOBAL_MIGRATIONS },
          vault: { ok: true, migrations: VAULT_MIGRATIONS },
          core: { ok: true },
        },
      });
    })
  );

  it.live("answers HEAD as GET, without the body", () =>
    Effect.gen(function* () {
      const response = yield* Effect.promise(() =>
        app.request("/v1/healthz", { method: "HEAD" }, stubEnv())
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("Cache-Control")).toBe("private, no-store");
      expect(yield* Effect.promise(() => response.text())).toBe("");
    })
  );

  it.live("wakes a probe vault no user can own", () =>
    Effect.gen(function* () {
      vaultNames.length = 0;
      yield* get("/v1/healthz", stubEnv());
      expect(vaultNames).toEqual(["__healthz__"]);
    })
  );

  it.live("passes a database a newer Worker migrated further", () =>
    Effect.gen(function* () {
      const response = yield* get(
        "/v1/healthz",
        stubEnv({
          d1Migrations: () => Promise.resolve(GLOBAL_MIGRATIONS + 1),
          vaultMigrations: () => Promise.resolve(VAULT_MIGRATIONS + 1),
        })
      );
      expect(response.status).toBe(200);
    })
  );

  it.live("answers 200 with the Core Worker unbound", () =>
    Effect.gen(function* () {
      const env = { ...stubEnv(), CORE: undefined };
      const response = yield* get("/v1/healthz", env);
      expect(response.status).toBe(200);
      expect(
        (yield* Effect.promise(() => response.json())).checks.core
      ).toEqual({
        ok: null,
        reason: "not bound",
      });
    })
  );

  it.live("answers 503 naming the failed check", () =>
    Effect.gen(function* () {
      const cases: [Stubs, string, unknown][] = [
        [
          { d1Migrations: () => Promise.resolve(0) },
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
          { vaultMigrations: () => Promise.resolve(0) },
          "vault",
          { ok: false, error: `applied 0 of ${VAULT_MIGRATIONS} migrations` },
        ],
        [
          {
            core: () =>
              Promise.reject(
                new FilesOpError({ code: "INTERNAL", retryable: true })
              ),
          },
          "core",
          { ok: false, error: "unreachable" },
        ],
        [
          { core: () => Promise.reject(new Error("connection refused")) },
          "core",
          { ok: false, error: "unreachable" },
        ],
      ];
      for (const [stubs, check, expected] of cases) {
        const response = yield* get("/v1/healthz", stubEnv(stubs));
        expect(response.status).toBe(503);
        const body = yield* Effect.promise(() => response.json());
        expect(body.ok).toBe(false);
        expect(body.checks[check]).toEqual(expected);
      }
    })
  );
});

describe("GET /app/session", () => {
  it.live("answers the caller of a valid AuthKit session token", () =>
    Effect.gen(function* () {
      const response = yield* get("/app/session", stubEnv(), {
        Authorization: `Bearer ${yield* Effect.promise(() => authKit.sign())}`,
      });
      expect(response.status).toBe(200);
      expect(yield* Effect.promise(() => response.json())).toEqual({
        workosUserId: USER_ID,
        sessionId: SESSION_ID,
        emailVerified: true,
      });
    })
  );

  it.live("answers 401 without a valid token", () =>
    Effect.gen(function* () {
      const expired = yield* Effect.promise(() =>
        authKit.sign({}, { expiresIn: -1 })
      );
      for (const headers of [
        {},
        { Authorization: "Bearer aaa.bbb.ccc" },
        { Authorization: `Bearer ${expired}` },
        { Authorization: `Basic ${btoa("user:pass")}` },
      ]) {
        const response = yield* get("/app/session", stubEnv(), headers);
        expect(response.status).toBe(401);
        expect(yield* Effect.promise(() => response.json())).toEqual({
          code: "UNAUTHENTICATED",
          error: "Sign in to use this route",
        });
      }
    })
  );

  it.live("answers 503 when WorkOS's keys can't be read", () =>
    Effect.gen(function* () {
      const unreachable = createApp({
        keySet: () => unreadableKeySet(new Error("fetch failed")),
      });
      const response = yield* Effect.flatMap(
        Effect.promise(() => authKit.sign()),
        (token) =>
          Effect.promise(() =>
            unreachable.request(
              "/app/session",
              { headers: { Authorization: `Bearer ${token}` } },
              stubEnv()
            )
          )
      );
      expect(response.status).toBe(503);
      expect((yield* Effect.promise(() => response.json())).code).toBe(
        "UNAVAILABLE"
      );
    })
  );
});

describe("routes", () => {
  it.live("lets no cache keep an answer", () =>
    Effect.gen(function* () {
      const token = yield* Effect.promise(() => authKit.sign());
      for (const [path, headers] of [
        ["/v1/healthz", {}],
        ["/app/session", { Authorization: `Bearer ${token}` }],
        ["/app/session", {}],
      ] as const) {
        const response = yield* get(path, stubEnv(), headers);
        expect(response.headers.get("Cache-Control")).toBe("private, no-store");
      }
    })
  );

  it.live("answers 404 for an unknown route", () =>
    Effect.gen(function* () {
      for (const path of ["/v1/nope", "/nope"]) {
        const response = yield* get(path, stubEnv());
        expect(response.status).toBe(404);
        expect(yield* Effect.promise(() => response.json())).toEqual({
          code: "NOT_FOUND",
          error: "No such route",
        });
      }
    })
  );

  it.live("refuses a /v1 read with a credential that isn't an API key", () =>
    Effect.gen(function* () {
      const response = yield* get("/v1/cards", stubEnv(), {
        Authorization: "Bearer teak_sk_test",
      });
      expect(response.status).toBe(401);
      expect((yield* Effect.promise(() => response.json())).code).toBe(
        "INVALID_API_KEY"
      );
    })
  );
});
