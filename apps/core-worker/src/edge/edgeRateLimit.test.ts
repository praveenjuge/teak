import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { RATE_LIMIT_CONFIG } from "@teak/convex/shared/rateLimits";
import {
  buildEdgeRateLimitSigningPayload,
  hmacSha256Hex,
  sha256Hex,
} from "@teak/files-protocol";
import { unstable_readConfig } from "wrangler";
import type { EdgeIdentityDeps } from "./edgeIdentity";
import {
  applyEdgeRateLimit,
  EDGE_API_REQUEST_LIMIT,
  EDGE_UNKNOWN_CREDENTIAL_LIMIT,
  type EdgeRateLimitEnv,
  MCP_BODY_READ_TIMEOUT_MS,
  type RateLimiter,
} from "./edgeRateLimit";

const SECRET = "edge-rate-limit-secret";
const CLIENT_IP = "198.51.100.4";
const keyFor = (suffix: string) =>
  `teakapi_secret_live_abcd${suffix}_${"e".repeat(64)}`;
const KEY_A = keyFor("0001");
const KEY_B = keyFor("0002");
const STRANGER_KEY = keyFor("9999");
const KNOWN_USER = { key: "user:teak-user-1", source: "api_key" };

const streamedMcpPost = (body: ReadableStream<Uint8Array>): Request =>
  new Request("https://teakvault.com/mcp", {
    method: "POST",
    body,
    headers: { Authorization: `Bearer ${KEY_A}` },
    duplex: "half",
  } as RequestInit & { duplex: "half" });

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

const deps = async (): Promise<EdgeIdentityDeps> => {
  const owners: Record<string, string> = {
    [await sha256Hex(KEY_A)]: "teak-user-1",
    [await sha256Hex(KEY_B)]: "teak-user-1",
  };
  return {
    fetcher: ((_url: string, init: RequestInit = {}) => {
      const { tokenHash } = JSON.parse(String(init.body)) as {
        tokenHash?: string;
      };
      return Promise.resolve(
        Response.json({ userId: owners[tokenHash ?? ""] ?? null })
      );
    }) as typeof fetch,
  };
};

const env = (
  limits: { api?: RateLimiter; unknown?: RateLimiter } = {}
): EdgeRateLimitEnv & { api: FakeLimiter; unknown: FakeLimiter } => {
  const api = (limits.api as FakeLimiter | undefined) ?? new FakeLimiter(2);
  const unknown =
    (limits.unknown as FakeLimiter | undefined) ?? new FakeLimiter(3);
  return {
    API_PUBLIC_HOST: "teakvault.com",
    API_REQUEST_LIMITER: api,
    API_UPSTREAM_ORIGIN: "https://upstream.example.convex.site",
    EDGE_IDENTITY: new MemoryKv() as unknown as KVNamespace,
    FILES_SIGNING_SECRET: SECRET,
    UNKNOWN_CREDENTIAL_LIMITER: unknown,
    api,
    unknown,
  };
};

const ctx = { waitUntil: () => undefined };

class MemoryKv {
  private readonly values = new Map<string, string>();

  get(key: string) {
    return Promise.resolve(this.values.get(key) ?? null);
  }

  put(key: string, value: string) {
    this.values.set(key, value);
    return Promise.resolve();
  }
}

const request = (
  path: string,
  init: { body?: string; key?: string; method?: string } = {}
) =>
  new Request(`https://teakvault.com${path}`, {
    method: init.method ?? (init.body ? "POST" : "GET"),
    body: init.body,
    headers: {
      "cf-connecting-ip": CLIENT_IP,
      ...(init.key ? { Authorization: `Bearer ${init.key}` } : {}),
    },
  });

const limit = async (
  shared: EdgeRateLimitEnv,
  req: Request
): Promise<Awaited<ReturnType<typeof applyEdgeRateLimit>>> =>
  applyEdgeRateLimit(req, shared, ctx, await deps());

describe("a known user", () => {
  test("is charged to one bucket across all of their API keys", async () => {
    const shared = env();
    await limit(shared, request("/api/v1/cards", { key: KEY_A }));
    await limit(shared, request("/api/v1/cards", { key: KEY_B }));
    expect(shared.api.keys).toEqual(["user:teak-user-1", "user:teak-user-1"]);
  });

  test("within the limit, is forwarded with an attestation bound to the credential", async () => {
    const outcome = await limit(
      env(),
      request("/api/v1/cards", { key: KEY_A })
    );
    expect("attestation" in outcome).toBe(true);
    const value = "attestation" in outcome ? outcome.attestation : null;
    const [expiresAt = "", signature] = (value ?? "").split(".");
    const now = Math.floor(Date.now() / 1000);
    expect(Number(expiresAt)).toBeGreaterThan(now);
    expect(Number(expiresAt)).toBeLessThanOrEqual(now + 60);
    expect(signature).toBe(
      await hmacSha256Hex(
        SECRET,
        buildEdgeRateLimitSigningPayload({
          credentialSha256: await sha256Hex(`Bearer ${KEY_A}`),
          expiresAt,
        })
      )
    );
  });

  test("over the limit, gets the public API's 429", async () => {
    const shared = env();
    await limit(shared, request("/api/v1/cards", { key: KEY_A }));
    await limit(shared, request("/api/v1/cards", { key: KEY_B }));
    const outcome = await limit(
      shared,
      request("/api/v1/cards", { key: KEY_A })
    );
    const response = "response" in outcome ? outcome.response : null;

    expect(response?.status).toBe(429);
    expect(await response?.json()).toMatchObject({
      code: "RATE_LIMITED",
      error: "Too many requests",
    });
    expect(response?.headers.get("retry-after")).toBe("60");
    expect(response?.headers.get("ratelimit-limit")).toBe(
      String(EDGE_API_REQUEST_LIMIT)
    );
    expect(response?.headers.get("ratelimit-remaining")).toBe("0");
    expect(response?.headers.get("access-control-allow-origin")).toBe("*");
    expect(response?.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/u);
  });

  test(
    "stops waiting for a refused MCP body that stalls under the cap",
    async () => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"id":1,'));
        },
      });
      const outcome = await limit(
        env({ api: new FakeLimiter(0) }),
        streamedMcpPost(body)
      );
      const response = "response" in outcome ? outcome.response : null;
      expect(response?.status).toBe(429);
      expect(await response?.json()).toMatchObject({
        jsonrpc: "2.0",
        id: null,
      });
    },
    MCP_BODY_READ_TIMEOUT_MS + 1000
  );

  test.each([["a batch larger than the id lookup reads", 2000]])(
    "sends %s through unattested, so Convex charges each call",
    async (_label, calls) => {
      const batch = JSON.stringify(
        Array.from({ length: calls }, (_, id) => ({
          jsonrpc: "2.0",
          id,
          method: "tools/call",
          params: {
            name: "teak_v1_get_me",
            arguments: { pad: "x".repeat(32) },
          },
        }))
      );
      const outcome = await limit(
        env(),
        request("/mcp", { key: KEY_A, body: `  \n${batch}` })
      );
      expect(outcome).toEqual({ attestation: null, identity: KNOWN_USER });
    }
  );
});

describe("requests without a known user", () => {
  test("an unknown credential is limited per address on the stricter limiter, and attested once charged", async () => {
    const shared = env({ unknown: new FakeLimiter(1) });
    const first = await limit(
      shared,
      request("/api/v1/cards", { key: STRANGER_KEY })
    );
    const second = await limit(
      shared,
      request("/api/v1/cards", { key: STRANGER_KEY })
    );

    // Charged here, so Convex skips its shared invalid-credential bucket; it
    // is signed as an unknown-credential charge, never as the owner's limit.
    expect(first).toEqual({ attestation: expect.any(String) });
    const [expiresAt = "", signature] = (
      "attestation" in first ? (first.attestation ?? "") : ""
    ).split(".");
    const signed = async (charge: "owner" | "unknown_credential") =>
      await hmacSha256Hex(
        SECRET,
        buildEdgeRateLimitSigningPayload({
          charge,
          credentialSha256: await sha256Hex(`Bearer ${STRANGER_KEY}`),
          expiresAt,
        })
      );
    expect(signature).toBe(await signed("unknown_credential"));
    expect(signature).not.toBe(await signed("owner"));
    expect(shared.unknown.keys).toEqual([`ip:${CLIENT_IP}`, `ip:${CLIENT_IP}`]);
    expect(shared.api.keys).toEqual([]);
    const response = "response" in second ? second.response : null;
    expect(response?.status).toBe(429);
    expect(response?.headers.get("ratelimit-limit")).toBe(
      String(EDGE_UNKNOWN_CREDENTIAL_LIMIT)
    );
  });

  test("rotating made-up keys cannot make the edge ask Convex past the address limit", async () => {
    const lookups: string[] = [];
    const shared = env({ unknown: new FakeLimiter(2) });
    const outcomes: Awaited<ReturnType<typeof applyEdgeRateLimit>>[] = [];
    for (const suffix of ["1001", "1002", "1003", "1004", "1005"]) {
      outcomes.push(
        await applyEdgeRateLimit(
          request("/api/v1/cards", { key: keyFor(suffix) }),
          shared,
          ctx,
          {
            fetcher: ((_url: string, init: RequestInit = {}) => {
              lookups.push(String(init.body));
              return Promise.resolve(Response.json({ userId: null }));
            }) as typeof fetch,
          }
        )
      );
    }
    expect(lookups).toHaveLength(2);
    expect(
      outcomes.map((outcome) =>
        "response" in outcome ? outcome.response.status : "forwarded"
      )
    ).toEqual(["forwarded", "forwarded", 429, 429, 429]);
  });

  test("a verified OAuth token is looked up even when its address has spent the gate", async () => {
    const lookups: string[] = [];
    const shared = env({ unknown: new FakeLimiter(0) });
    const outcome = await applyEdgeRateLimit(
      request("/mcp", { key: "header.payload.signature" }),
      { ...shared, API_WORKOS_ISSUER: "https://auth.example.com" },
      ctx,
      {
        fetcher: ((_url: string, init: RequestInit = {}) => {
          lookups.push(String(init.body));
          return Promise.resolve(Response.json({ userId: "teak-user-2" }));
        }) as typeof fetch,
        verifyToken: () =>
          Promise.resolve({
            clientId: "client_1",
            consentId: "app_consent_1",
            workosUserId: "user_01SHARED",
          }),
      }
    );

    expect(lookups).toHaveLength(1);
    expect(shared.unknown.keys).toEqual([]);
    expect(shared.api.keys).toEqual(["user:teak-user-2"]);
    expect("attestation" in outcome && outcome.attestation).toBeTruthy();
  });

  test("rotating IPv6 addresses inside one /64 cannot outrun the address limit", async () => {
    const shared = env({ unknown: new FakeLimiter(2) });
    const statuses: (number | "forwarded")[] = [];
    for (const address of [
      "2001:db8:abcd:12::1",
      "2001:0DB8:ABCD:0012:ffff:0:0:2",
      "2001:db8:abcd:12:dead:beef:1:3",
    ]) {
      const outcome = await applyEdgeRateLimit(
        new Request("https://teakvault.com/api/v1/cards", {
          headers: {
            Authorization: `Bearer ${STRANGER_KEY}`,
            "cf-connecting-ip": address,
          },
        }),
        shared,
        ctx,
        await deps()
      );
      statuses.push(
        "response" in outcome ? outcome.response.status : "forwarded"
      );
    }
    expect(statuses).toEqual(["forwarded", "forwarded", 429]);
    expect(new Set(shared.unknown.keys)).toEqual(
      new Set(["ip:2001:db8:abcd:12::/64"])
    );
  });
});

describe("when the edge cannot limit", () => {
  test.each([["the limiter fails", { api: new FakeLimiter(5, true) }]])(
    "%s, the request goes through unattested for Convex to charge",
    async (_label, limiters) => {
      const shared = { ...env(), API_REQUEST_LIMITER: limiters.api };
      const outcome = await limit(
        shared,
        request("/api/v1/cards", { key: KEY_A })
      );
      expect(outcome).toEqual({ attestation: null });
    }
  );
});

describe("configuration", () => {
  const config = unstable_readConfig({
    config: resolve(import.meta.dir, "../../wrangler.jsonc"),
  });
  const limiters = Object.fromEntries(
    config.ratelimits.map((binding) => [binding.name, binding])
  );

  test("the production limiters count what the code reports", () => {
    expect(limiters.API_REQUEST_LIMITER?.simple).toEqual({
      limit: EDGE_API_REQUEST_LIMIT,
      period: 60,
    });
    expect(limiters.UNKNOWN_CREDENTIAL_LIMITER?.simple).toEqual({
      limit: EDGE_UNKNOWN_CREDENTIAL_LIMIT,
      period: 60,
    });
  });

  test("the edge limits match the Convex limits they stand in for", () => {
    expect(EDGE_API_REQUEST_LIMIT).toBe(
      RATE_LIMIT_CONFIG.publicApiRequests.capacity
    );
    expect(EDGE_UNKNOWN_CREDENTIAL_LIMIT).toBe(
      RATE_LIMIT_CONFIG.invalidApiAuth.capacity
    );
  });
});
