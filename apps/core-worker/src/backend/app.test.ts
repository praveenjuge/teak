import { isAppVersionBelow } from "@teak/shared/appVersions";
import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { FilesOpError } from "../protocol";
import { createApp } from "./app";
import type { Env } from "./env";
import { GLOBAL_MIGRATIONS } from "./health";
import { authKit, CLIENT_ID } from "./test/authKit";
import { unreadableKeySet } from "./test/jwtKit";
import { VAULT_MIGRATIONS } from "./vault/userVault";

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

describe("the API builds older than 1.1.0 called", () => {
  const post = (path: string, env: Env) =>
    Effect.promise(() =>
      app.request(path, { body: "{}", method: "POST" }, env)
    );

  it.live("still tells those builds to update", () =>
    Effect.gen(function* () {
      const response = yield* post("/app/auth/getAuthMode", stubEnv());
      expect(response.status).toBe(200);
      const { minimumAppVersions } = yield* Effect.promise(() =>
        response.json()
      );
      for (const minimum of Object.values(minimumAppVersions)) {
        expect(isAppVersionBelow("1.0.99", String(minimum))).toBe(true);
      }
    })
  );

  it.live("is gone", () =>
    Effect.gen(function* () {
      for (const path of [
        "/app/auth/getCurrentUser",
        "/app/cards/createCard",
        "/app/cards/searchMobileCardSummariesPaginated",
        "/app/workosBootstrap/ensureUserWithSignup",
      ]) {
        expect((yield* post(path, stubEnv())).status).toBe(404);
      }
      expect((yield* get("/app/session", stubEnv())).status).toBe(404);
    })
  );
});

describe("POST /v1/me/bootstrap", () => {
  it.live("answers 503 when WorkOS's keys can't be read", () =>
    Effect.gen(function* () {
      const unreachable = createApp({
        keySet: () => unreadableKeySet(new Error("fetch failed")),
      });
      const response = yield* Effect.flatMap(authKit.sign(), (token) =>
        Effect.promise(() =>
          unreachable.request(
            "/v1/me/bootstrap",
            {
              body: "{}",
              headers: { Authorization: `Bearer ${token}` },
              method: "POST",
            },
            stubEnv()
          )
        )
      );
      expect(response.status).toBe(503);
      expect((yield* Effect.promise(() => response.json())).code).toBe(
        "SERVICE_UNAVAILABLE"
      );
    })
  );
});

describe("routes", () => {
  it.live("lets no cache keep an answer", () =>
    Effect.gen(function* () {
      for (const path of ["/v1/healthz", "/v1/auth/config", "/v1/cards"]) {
        const response = yield* get(path, stubEnv());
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
