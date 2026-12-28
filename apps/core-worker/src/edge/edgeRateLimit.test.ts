import { resolve } from "node:path";
import { RATE_LIMIT_CONFIG } from "@teak/shared/rateLimits";
import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { unstable_readConfig } from "wrangler";
import type { V1Caller, V1Refusal } from "../backend/auth/v1Caller";
import {
  applyEdgeRateLimit,
  EDGE_API_REQUEST_LIMIT,
  EDGE_UNKNOWN_CREDENTIAL_LIMIT,
  type EdgeAuthorize,
  type EdgeRateLimitEnv,
  MCP_BODY_READ_TIMEOUT_MS,
  type RateLimiter,
} from "./edgeRateLimit";

// The edge's limits in isolation: what it charges, by which key, and what it
// hands the backend. The 429s a client sees, and every credential kind end to
// end, are in packages/tests (journey/19-api-edge.e2e.ts).

const CLIENT_IP = "198.51.100.4";
const keyFor = (suffix: string) =>
  `teakapi_secret_live_abcd${suffix}_${"e".repeat(64)}`;
const KEY_A = keyFor("0001");
const KEY_B = keyFor("0002");
const STRANGER_KEY = keyFor("9999");

class FakeLimiter implements RateLimiter {
  readonly keys: string[] = [];
  private readonly counts = new Map<string, number>();
  private readonly allowed: number;
  private readonly fail: boolean;

  constructor(allowed: number, fail = false) {
    this.allowed = allowed;
    this.fail = fail;
  }

  limit({ key }: { key: string }) {
    if (this.fail) {
      return Promise.reject(new Error("limiter unavailable"));
    }
    this.keys.push(key);
    const count = (this.counts.get(key) ?? 0) + 1;
    this.counts.set(key, count);
    return Promise.resolve({ success: count <= this.allowed });
  }
}

const callerFor = (teakUserId: string): V1Caller => ({
  cardSource: "api",
  rateLimitKey: `component:${teakUserId}`,
  session: null,
  teakUserId,
});
const INVALID: V1Refusal = {
  status: 401,
  body: { code: "INVALID_API_KEY", error: "Invalid or revoked API key" },
  headers: {},
};

const backend = () => {
  const checked: string[] = [];
  const authorize: EdgeAuthorize = (request, resource) => {
    const token = request.headers.get("authorization")?.slice(7) ?? "";
    checked.push(`${resource}:${token}`);
    return Promise.resolve(
      [KEY_A, KEY_B].includes(token) ? callerFor("teak-user-1") : INVALID
    );
  };
  return { authorize, checked };
};

const env = (
  limits: { api?: FakeLimiter; unknown?: FakeLimiter } = {}
): EdgeRateLimitEnv & { api: FakeLimiter; unknown: FakeLimiter } => {
  const api = limits.api ?? new FakeLimiter(2);
  const unknown = limits.unknown ?? new FakeLimiter(3);
  return {
    API_PUBLIC_HOST: "teakvault.com",
    API_REQUEST_LIMITER: api,
    UNKNOWN_CREDENTIAL_LIMITER: unknown,
    api,
    unknown,
  };
};

const request = (
  path: string,
  init: { address?: string; body?: string; key?: string } = {}
) =>
  new Request(`https://teakvault.com${path}`, {
    method: init.body ? "POST" : "GET",
    body: init.body,
    headers: {
      "cf-connecting-ip": init.address ?? CLIENT_IP,
      ...(init.key ? { Authorization: `Bearer ${init.key}` } : {}),
    },
  });

const statusOf = (outcome: Awaited<ReturnType<typeof applyEdgeRateLimit>>) =>
  "response" in outcome ? outcome.response.status : "forwarded";

describe("a known user", () => {
  it.live(
    "is checked once, charged to one bucket across their keys, and handed over",
    () =>
      Effect.gen(function* () {
        const shared = env();
        const { authorize, checked } = backend();
        const outcome = yield* Effect.promise(() =>
          applyEdgeRateLimit(
            request("/api/v1/cards", { key: KEY_A }),
            shared,
            authorize
          )
        );
        yield* Effect.promise(() =>
          applyEdgeRateLimit(
            request("/api/v1/cards", { key: KEY_B }),
            shared,
            authorize
          )
        );
        expect(checked).toEqual([`api:${KEY_A}`, `api:${KEY_B}`]);
        expect(shared.api.keys).toEqual([
          "user:teak-user-1",
          "user:teak-user-1",
        ]);
        expect(outcome).toEqual({
          handoff: {
            auth: { resource: "api", result: callerFor("teak-user-1") },
            charge: "owner",
          },
        });
      })
  );

  it.live("on /mcp and /api/mcp, is checked for the MCP resource", () =>
    Effect.gen(function* () {
      const { authorize, checked } = backend();
      for (const path of ["/mcp", "/api/mcp"]) {
        yield* Effect.promise(() =>
          applyEdgeRateLimit(
            request(path, { key: KEY_A, body: "{}" }),
            env(),
            authorize
          )
        );
      }
      expect(checked).toEqual([`mcp:${KEY_A}`, `mcp:${KEY_A}`]);
    })
  );

  it.live(
    "refused on /mcp, answers a JSON-RPC error even when the body stalls",
    () =>
      Effect.gen(function* () {
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('{"id":1,'));
          },
        });
        const outcome = yield* Effect.promise(() =>
          applyEdgeRateLimit(
            new Request("https://teakvault.com/mcp", {
              method: "POST",
              body,
              headers: { Authorization: `Bearer ${KEY_A}` },
              duplex: "half",
            } as RequestInit & { duplex: "half" }),
            env({ api: new FakeLimiter(0) }),
            backend().authorize
          )
        );
        const response = "response" in outcome ? outcome.response : null;
        expect(response?.status).toBe(429);
        expect(response?.headers.get("retry-after")).toBe("60");
        expect(
          yield* Effect.promise(() => Promise.resolve(response?.json()))
        ).toMatchObject({
          jsonrpc: "2.0",
          id: null,
          error: { code: -31_429 },
        });
      }),
    MCP_BODY_READ_TIMEOUT_MS + 1000
  );
});

describe("requests without a known user", () => {
  it.live(
    "a refused credential is limited per address, and its refusal handed over",
    () =>
      Effect.gen(function* () {
        const shared = env();
        const outcome = yield* Effect.promise(() =>
          applyEdgeRateLimit(
            request("/api/v1/cards", { key: STRANGER_KEY }),
            shared,
            backend().authorize
          )
        );
        expect(shared.unknown.keys).toEqual([`ip:${CLIENT_IP}`]);
        expect(shared.api.keys).toEqual([]);
        expect(outcome).toEqual({
          handoff: {
            auth: { resource: "api", result: INVALID },
            charge: "unknown_credential",
          },
        });
      })
  );

  it.live(
    "a request without a credential is limited per address, and nothing is checked",
    () =>
      Effect.gen(function* () {
        const shared = env();
        const { authorize, checked } = backend();
        const outcome = yield* Effect.promise(() =>
          applyEdgeRateLimit(request("/api/openapi.json"), shared, authorize)
        );
        expect(checked).toEqual([]);
        expect(shared.api.keys).toEqual([`ip:${CLIENT_IP}`]);
        expect(outcome).toEqual({ handoff: { charge: null } });
      })
  );

  it.live(
    "rotating IPv6 addresses inside one /64 cannot outrun the address limit",
    () =>
      Effect.gen(function* () {
        const shared = env({ unknown: new FakeLimiter(2) });
        const statuses: (number | "forwarded")[] = [];
        for (const address of [
          "2001:db8:abcd:12::1",
          "2001:0DB8:ABCD:0012:ffff:0:0:2",
          "2001:db8:abcd:12:dead:beef:1:3",
        ]) {
          statuses.push(
            statusOf(
              yield* Effect.promise(() =>
                applyEdgeRateLimit(
                  request("/api/v1/cards", { key: STRANGER_KEY, address }),
                  shared,
                  backend().authorize
                )
              )
            )
          );
        }
        expect(statuses).toEqual(["forwarded", "forwarded", 429]);
        expect(new Set(shared.unknown.keys)).toEqual(
          new Set(["ip:2001:db8:abcd:12::/64"])
        );
      })
  );
});

describe("when the edge cannot limit", () => {
  it.live(
    "a failing limiter charges nothing, so the backend charges its own",
    () =>
      Effect.gen(function* () {
        const outcome = yield* Effect.promise(() =>
          applyEdgeRateLimit(
            request("/api/v1/cards", { key: KEY_A }),
            env({ api: new FakeLimiter(5, true) }),
            backend().authorize
          )
        );
        expect(outcome).toEqual({
          handoff: {
            auth: { resource: "api", result: callerFor("teak-user-1") },
            charge: null,
          },
        });
      })
  );

  it.live(
    "a failing check is limited per address and handed over unchecked",
    () =>
      Effect.gen(function* () {
        const outcome = yield* Effect.promise(() =>
          applyEdgeRateLimit(
            request("/api/v1/cards", { key: KEY_A }),
            env(),
            () => Promise.reject(new Error("D1 unavailable"))
          )
        );
        expect(outcome).toEqual({ handoff: { charge: null } });
      })
  );
});

describe("configuration", () => {
  const config = unstable_readConfig({
    config: resolve(import.meta.dir, "../../wrangler.jsonc"),
  });
  const limiters = Object.fromEntries(
    config.ratelimits.map((binding) => [binding.name, binding])
  );

  it("the production limiters count what the code reports", () => {
    expect(limiters.API_REQUEST_LIMITER?.simple).toEqual({
      limit: EDGE_API_REQUEST_LIMIT,
      period: 60,
    });
    expect(limiters.UNKNOWN_CREDENTIAL_LIMITER?.simple).toEqual({
      limit: EDGE_UNKNOWN_CREDENTIAL_LIMIT,
      period: 60,
    });
  });

  it("the edge limits match the backend limits they stand in for", () => {
    expect(EDGE_API_REQUEST_LIMIT).toBe(
      RATE_LIMIT_CONFIG.publicApiRequests.capacity
    );
    expect(EDGE_UNKNOWN_CREDENTIAL_LIMIT).toBe(
      RATE_LIMIT_CONFIG.invalidApiAuth.capacity
    );
  });
});
