import { describe, expect, test } from "bun:test";
import {
  buildEdgeRateLimitSigningPayload,
  EDGE_RATE_LIMIT_HEADER,
  hmacSha256Hex,
  sha256Hex,
} from "@teak/files-protocol";
import type { Env } from "../env";
import { fakeD1, migratedGlobalDb } from "../test/storage";
import {
  edgeRateLimitCharge,
  limitApiRequest,
  limitInvalidAuth,
} from "./rateLimits";

// The public API's request limits: the edge's signed charge, the shared
// invalid-credential limit, and each caller's own limit in their vault.

const SECRET = "test-signing-secret-0123456789abcdef";
const BEARER = "Bearer teak_sk_live_example";

const attested = async (charge?: "owner" | "unknown_credential") => {
  const expiresAt = String(Math.floor(Date.now() / 1000) + 30);
  const signature = await hmacSha256Hex(
    SECRET,
    buildEdgeRateLimitSigningPayload({
      charge,
      credentialSha256: await sha256Hex(BEARER),
      expiresAt,
    })
  );
  return new Request("https://teak-api.example/v1/cards", {
    headers: {
      authorization: BEARER,
      ...(charge
        ? { [EDGE_RATE_LIMIT_HEADER]: `${expiresAt}.${signature}` }
        : {}),
    },
  });
};

const envWith = (fields: Partial<Env>) =>
  ({
    FILES_SIGNING_SECRET: SECRET,
    GLOBAL_DB: fakeD1(migratedGlobalDb()),
    TEAK_API_SERVES_WRITES: "true",
    ...fields,
  }) as Env;

describe("edgeRateLimitCharge", () => {
  test("reads which limit the edge charged", async () => {
    const env = envWith({});
    expect(await edgeRateLimitCharge(env, await attested("owner"))).toBe(
      "owner"
    );
    expect(
      await edgeRateLimitCharge(env, await attested("unknown_credential"))
    ).toBe("unknown_credential");
    expect(await edgeRateLimitCharge(env, await attested())).toBeNull();
  });

  test("ignores a header signed for another credential", async () => {
    const request = await attested("owner");
    const forged = new Request(request, {
      headers: {
        authorization: "Bearer someone_else",
        [EDGE_RATE_LIMIT_HEADER]:
          request.headers.get(EDGE_RATE_LIMIT_HEADER) ?? "",
      },
    });
    expect(await edgeRateLimitCharge(envWith({}), forged)).toBeNull();
  });
});

describe("limitInvalidAuth", () => {
  const limiter = (success: boolean) => {
    const keys: string[] = [];
    return {
      keys,
      binding: {
        limit: ({ key }: { key: string }) => {
          keys.push(key);
          return Promise.resolve({ success });
        },
      } as RateLimit,
    };
  };

  test("refuses once the shared limit is spent, as Convex does", async () => {
    const spent = limiter(false);
    const refusal = await limitInvalidAuth(
      envWith({ INVALID_AUTH_LIMITER: spent.binding }),
      await attested()
    );
    expect(spent.keys).toEqual(["public-api-invalid-auth"]);
    expect(refusal).toMatchObject({
      body: { code: "RATE_LIMITED", error: "Too many requests" },
      headers: { "RateLimit-Limit": "60", "Retry-After": "1" },
      status: 429,
    });
  });

  test("charges nothing the edge charged, or where teak-api takes no writes", async () => {
    const spent = limiter(false);
    expect(
      await limitInvalidAuth(
        envWith({ INVALID_AUTH_LIMITER: spent.binding }),
        await attested("unknown_credential")
      )
    ).toBeNull();
    expect(
      await limitInvalidAuth(
        envWith({
          INVALID_AUTH_LIMITER: spent.binding,
          TEAK_API_SERVES_WRITES: undefined,
        }),
        await attested()
      )
    ).toBeNull();
    expect(spent.keys).toEqual([]);
  });
});

describe("limitApiRequest", () => {
  const vaults = (answer: { ok: boolean; retryAt?: number }) => {
    const charged: { key: string; teakUserId: string }[] = [];
    return {
      charged,
      USER_VAULT: {
        getByName: () => ({
          chargeApiRequest: (teakUserId: string, key: string) => {
            charged.push({ key, teakUserId });
            return Promise.resolve(answer);
          },
        }),
      } as unknown as Env["USER_VAULT"],
    };
  };
  const caller = { rateLimitKey: "apikey_1", teakUserId: "teak_user_1" };

  test("charges the caller's own bucket unless the edge charged its owner", async () => {
    const open = vaults({ ok: true });
    expect(
      await limitApiRequest(
        envWith({ USER_VAULT: open.USER_VAULT }),
        await attested(),
        caller
      )
    ).toBeNull();
    expect(open.charged).toEqual([
      { key: "key:apikey_1", teakUserId: "teak_user_1" },
    ]);
    await limitApiRequest(
      envWith({ USER_VAULT: open.USER_VAULT }),
      await attested("owner"),
      caller
    );
    expect(open.charged).toHaveLength(1);
  });

  test("answers 429 with when to retry once the bucket is empty", async () => {
    const empty = vaults({ ok: false, retryAt: Date.now() + 2500 });
    const refusal = await limitApiRequest(
      envWith({ USER_VAULT: empty.USER_VAULT }),
      await attested("unknown_credential"),
      caller
    );
    expect(refusal).toMatchObject({
      headers: { "RateLimit-Limit": "120", "Retry-After": "3" },
      status: 429,
    });
  });
});
