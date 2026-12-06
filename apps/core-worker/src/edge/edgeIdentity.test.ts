import { describe, expect, test } from "bun:test";
import { sha256Hex } from "@teak/files-protocol";
import type { BackendEdge } from "./apiProxy";
import type { EdgeIdentityLookup } from "./edgeIdentity";
import {
  EDGE_IDENTITY_KNOWN_TTL_SECONDS,
  EDGE_IDENTITY_UNKNOWN_TTL_SECONDS,
  type EdgeIdentityDeps,
  type EdgeIdentityEnv,
  resolveEdgeIdentity,
} from "./edgeIdentity";

const API_KEY = `teakapi_secret_live_abcd1234_${"f".repeat(64)}`;
const JWT = "header.payload.signature";
const CLIENT_IP = "203.0.113.9";

class FakeKv {
  readonly values = new Map<string, string>();
  readonly ttls = new Map<string, number | undefined>();

  get(key: string): Promise<string | null> {
    return Promise.resolve(this.values.get(key) ?? null);
  }

  put(
    key: string,
    value: string,
    options?: { expirationTtl?: number }
  ): Promise<void> {
    this.values.set(key, value);
    this.ttls.set(key, options?.expirationTtl);
    return Promise.resolve();
  }
}

/** The backend's edge identity lookup, answering from `owners`. */
const teakApi = (
  owners: Record<string, string>,
  answer?: () => Promise<string | null>
) => {
  const lookups: EdgeIdentityLookup[] = [];
  const edge: BackendEdge = {
    fetch: () => Promise.reject(new Error("not proxied here")),
    identity: (lookup) => {
      lookups.push(lookup);
      if (answer) {
        return answer();
      }
      const credential =
        "apiKey" in lookup ? lookup.apiKey : lookup.workosUserId;
      return Promise.resolve(
        new Map(Object.entries(owners)).get(credential) ?? null
      );
    },
  };
  return { edge, lookups };
};

const env = (
  edge: BackendEdge | undefined,
  kv = new FakeKv()
): EdgeIdentityEnv & { kv: FakeKv } => ({
  API_PUBLIC_HOST: "teakvault.com",
  WORKOS_AUTHKIT_DOMAIN: "https://auth.example.com",
  EDGE_IDENTITY: kv as unknown as KVNamespace,
  BACKEND: edge,
  kv,
});

const pending: Promise<unknown>[] = [];
const ctx = {
  waitUntil(promise: Promise<unknown>) {
    pending.push(promise);
  },
};
const settle = async () => {
  await Promise.all(pending.splice(0));
};

const request = (path: string, authorization?: string) =>
  new Request(`https://teakvault.com${path}`, {
    headers: {
      "cf-connecting-ip": CLIENT_IP,
      ...(authorization ? { Authorization: authorization } : {}),
    },
  });

const verifiedAs =
  (workosUserId: string): EdgeIdentityDeps["verifyToken"] =>
  (token, config) =>
    Promise.resolve(
      token === JWT && config.issuer === "https://auth.example.com"
        ? { clientId: "client_1", consentId: "app_consent_1", workosUserId }
        : null
    );

describe("API keys", () => {
  test("bucket by the key owner the backend names", async () => {
    const { edge, lookups } = teakApi({ [API_KEY]: "teak-user-1" });
    const identity = await resolveEdgeIdentity(
      request("/api/v1/cards", `Bearer ${API_KEY}`),
      env(edge),
      ctx
    );

    expect(identity).toEqual({ key: "user:teak-user-1", source: "api_key" });
    expect(lookups).toEqual([{ apiKey: API_KEY }]);
  });

  test("answer from KV for five minutes once the backend names the owner", async () => {
    const { edge, lookups } = teakApi({ [API_KEY]: "teak-user-1" });
    const shared = env(edge);
    const req = () => request("/api/v1/cards", `Bearer ${API_KEY}`);

    const first = await resolveEdgeIdentity(req(), shared, ctx);
    await settle();
    const second = await resolveEdgeIdentity(req(), shared, ctx);

    expect(second).toEqual(first);
    expect(lookups).toHaveLength(1);
    expect(shared.kv.ttls.get(`key:${await sha256Hex(API_KEY)}`)).toBe(
      EDGE_IDENTITY_KNOWN_TTL_SECONDS
    );
  });

  test("an unknown key falls back to the address, remembered for a minute", async () => {
    const { edge, lookups } = teakApi({});
    const shared = env(edge);
    const req = () => request("/api/v1/cards", `Bearer ${API_KEY}`);

    const first = await resolveEdgeIdentity(req(), shared, ctx);
    await settle();
    const second = await resolveEdgeIdentity(req(), shared, ctx);

    expect(first).toEqual({ key: `ip:${CLIENT_IP}`, source: "address" });
    expect(second).toEqual(first);
    expect(lookups).toHaveLength(1);
    expect(shared.kv.ttls.get(`key:${await sha256Hex(API_KEY)}`)).toBe(
      EDGE_IDENTITY_UNKNOWN_TTL_SECONDS
    );
  });

  test("fall back to the address without caching when the backend fails", async () => {
    const { edge, lookups } = teakApi({}, () =>
      Promise.reject(new Error("the backend down"))
    );
    const shared = env(edge);
    const req = () => request("/api/v1/cards", `Bearer ${API_KEY}`);

    const first = await resolveEdgeIdentity(req(), shared, ctx);
    await settle();
    await resolveEdgeIdentity(req(), shared, ctx);

    expect(first.key).toBe(`ip:${CLIENT_IP}`);
    expect(shared.kv.values.size).toBe(0);
    expect(lookups).toHaveLength(2);
  });

  test("bucket by address on a deployment without the backend", async () => {
    const identity = await resolveEdgeIdentity(
      request("/api/v1/cards", `Bearer ${API_KEY}`),
      env(undefined),
      ctx
    );
    expect(identity).toEqual({ key: `ip:${CLIENT_IP}`, source: "address" });
  });
});

describe("WorkOS access tokens", () => {
  test("bucket by the Teak user the verified token maps to", async () => {
    const { edge, lookups } = teakApi({ user_01VERIFIED: "teak-user-2" });
    const identity = await resolveEdgeIdentity(
      request("/mcp", `Bearer ${JWT}`),
      env(edge),
      ctx,
      { verifyToken: verifiedAs("user_01VERIFIED") }
    );
    expect(identity).toEqual({ key: "user:teak-user-2", source: "oauth" });
    expect(lookups).toEqual([{ workosUserId: "user_01VERIFIED" }]);
  });

  test("a token that fails verification never reaches the backend", async () => {
    const { edge, lookups } = teakApi({});
    const identity = await resolveEdgeIdentity(
      request("/mcp", "Bearer forged.token.value"),
      env(edge),
      ctx,
      { verifyToken: verifiedAs("user_01VERIFIED") }
    );
    expect(identity).toEqual({ key: `ip:${CLIENT_IP}`, source: "address" });
    expect(lookups).toHaveLength(0);
  });
});

describe("requests without a usable credential", () => {
  test.each([
    ["a non-bearer scheme", `Basic ${btoa("user:pass")}`],
    ["a malformed API key", "Bearer teakapi_secret_live_short"],
  ])("bucket by address with %s", async (_label, authorization) => {
    const { edge, lookups } = teakApi({});
    const identity = await resolveEdgeIdentity(
      request("/api/v1/cards", authorization),
      env(edge),
      ctx,
      { verifyToken: verifiedAs("user_01VERIFIED") }
    );
    expect(identity).toEqual({ key: `ip:${CLIENT_IP}`, source: "address" });
    expect(lookups).toHaveLength(0);
  });
});

describe("with the real WorkOS token verifier", () => {
  test("a token signed by the configured issuer for this audience maps to its user", async () => {
    const { exportJWK, generateKeyPair, SignJWT } = await import("jose");
    const issuer = "https://auth-real.example.com";
    const { privateKey, publicKey } = await generateKeyPair("RS256");
    const jwk = { ...(await exportJWK(publicKey)), alg: "RS256", kid: "k1" };
    const now = Math.floor(Date.now() / 1000);
    const sign = (audience: string) =>
      new SignJWT({
        client_id: "client_01EDGE",
        scope: "openid profile email",
        sid: "app_consent_01EDGE",
      })
        .setProtectedHeader({ alg: "RS256", kid: "k1" })
        .setIssuer(issuer)
        .setAudience(audience)
        .setSubject("user_01REAL")
        .setIssuedAt(now)
        .setExpirationTime(now + 300)
        .sign(privateKey);

    const originalFetch = globalThis.fetch;
    globalThis.fetch = ((input: RequestInfo | URL) =>
      String(input instanceof Request ? input.url : input) ===
      `${issuer}/oauth2/jwks`
        ? Promise.resolve(Response.json({ keys: [jwk] }))
        : Promise.reject(new Error("unexpected fetch"))) as typeof fetch;
    try {
      const { edge } = teakApi({ user_01REAL: "teak-user-real" });
      const resolve = async (path: string, audience: string) =>
        resolveEdgeIdentity(
          request(path, `Bearer ${await sign(audience)}`),
          { ...env(edge), WORKOS_AUTHKIT_DOMAIN: issuer },
          ctx
        );

      expect(await resolve("/mcp", "https://teakvault.com/mcp")).toEqual({
        key: "user:teak-user-real",
        source: "oauth",
      });
      expect(await resolve("/mcp", "https://teakvault.com/api")).toEqual({
        key: `ip:${CLIENT_IP}`,
        source: "address",
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
