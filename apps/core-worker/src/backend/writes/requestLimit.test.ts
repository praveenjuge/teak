import {
  beforeEach,
  describe,
  expect,
  it,
} from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { createApp } from "../app";
import { requestBucket } from "../auth/rateLimits";
import type { Env } from "../env";
import { insertKey } from "../global/apiKeys";
import { authKit, CLIENT_ID } from "../test/authKit";
import { fakeVault, spendRequestLimit } from "../test/fakeVault";
import { testGlobal } from "../test/storage";
import {
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../test/vaultScenario";
import { vaultRows } from "../vault/vaultSql";

// A key's request reaches its vault once: that one call charges the request
// limit and does the work. `/mcp`'s are in ../mcp/mcp.test.ts.

const app = createApp({ keySet: () => authKit.keySet });
let world: Scenario;
let key: string;
let bucket: string;
const calls: string[] = [];

beforeEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      world = yield* scenario();
      yield* world.put("users", [userDoc()]);
      const inserted = yield* insertKey(testGlobal(world.d1), {
        name: "Default API key",
        now: Date.now(),
        ownerId: TEAK_USER,
        scopes: ["full_access"],
      });
      key = inserted.key;
      bucket = requestBucket({ rateLimitKey: `component:${inserted.keyId}` });
      calls.length = 0;
    })
  )
);

const call = (
  method: string,
  path: string,
  { body, token = key }: { body?: unknown; token?: string } = {}
) =>
  Effect.promise(() =>
    app.request(
      path,
      {
        method,
        body: body === undefined ? undefined : JSON.stringify(body),
        headers: { Authorization: `Bearer ${token}` },
      },
      {
        WORKOS_CLIENT_ID: CLIENT_ID,
        GLOBAL_DB: world.d1,
        USER_VAULT: { getByName: () => fakeVault(world, calls) },
      } as unknown as Env
    )
  );

const charged = Effect.suspend(() =>
  vaultRows<{ value: number }>(
    world.stores.vault
      .sql`SELECT value FROM rate_limits WHERE limit_key = ${bucket}`
  )
).pipe(Effect.map(([row]) => (row ? Math.round(120 - row.value) : 0)));

const savedCards = Effect.suspend(() =>
  vaultRows(world.stores.vault.sql`SELECT id FROM cards`)
);

describe("a key's request limit", () => {
  it.live("is charged by the one call that does the work", () =>
    Effect.gen(function* () {
      const listed = yield* call("GET", "/v1/cards");
      expect(listed.status).toBe(200);
      expect(calls).toEqual(["serveRead"]);
      const created = yield* call("POST", "/v1/cards", {
        body: { content: "One call" },
      });
      expect(created.status).toBe(200);
      expect(calls).toEqual(["serveRead", "serveWrite"]);
      expect(yield* charged).toBe(2);
    })
  );

  it.live("refuses a request over it before any work", () =>
    Effect.gen(function* () {
      yield* spendRequestLimit(world, bucket);
      const created = yield* call("POST", "/v1/cards", {
        body: { content: "Over the limit" },
      });
      expect(created.status).toBe(429);
      expect(created.headers.get("RateLimit-Limit")).toBe("120");
      expect(created.headers.get("Retry-After")).toMatch(/^\d+$/u);
      expect(created.headers.get("X-Request-Id")).toBeTruthy();
      expect(yield* Effect.promise(() => created.json())).toEqual({
        code: "RATE_LIMITED",
        error: "Too many requests",
        retryAt: expect.any(Number),
      });
      expect((yield* call("GET", "/v1/cards")).status).toBe(429);
      expect(calls).toEqual(["serveWrite", "serveRead"]);
      expect(yield* savedCards).toEqual([]);
    })
  );

  it.live("counts requests refused without the vault's work", () =>
    Effect.gen(function* () {
      const invalid = yield* call("POST", "/v1/cards", { body: { tags: 3 } });
      expect(invalid.status).toBe(400);
      const sessionOnly = yield* call("GET", "/v1/api-keys");
      expect(sessionOnly.status).toBe(403);
      expect(calls).toEqual(["chargeApiRequest", "chargeApiRequest"]);
      expect(yield* charged).toBe(2);
      yield* spendRequestLimit(world, bucket);
      expect(
        (yield* call("POST", "/v1/cards", { body: { tags: 3 } })).status
      ).toBe(429);
      expect((yield* call("GET", "/v1/api-keys")).status).toBe(429);
    })
  );

  it.live("isn't charged for a Teak app's own calls", () =>
    Effect.gen(function* () {
      const token = yield* authKit.sign();
      expect((yield* call("GET", "/v1/cards", { token })).status).toBe(200);
      expect(calls).toEqual(["serveRead"]);
      expect(
        yield* vaultRows(world.stores.vault.sql`SELECT * FROM rate_limits`)
      ).toEqual([]);
    })
  );
});
