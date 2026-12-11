import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { Vaults } from "../../services";
import type { Env } from "../env";
import { fakeD1, migratedGlobalDb } from "../test/storage";
import type { EdgeHandoff } from "./edgeHandoff";
import { apiRequestLimit, invalidAuthLimit } from "./rateLimits";

const limitInvalidAuth = (env: Env, handoff: EdgeHandoff | null) =>
  Effect.runPromise(invalidAuthLimit(env, handoff));
const limitApiRequest = (
  env: Env,
  caller: { rateLimitKey: string; teakUserId: string }
) =>
  Effect.runPromise(
    apiRequestLimit(caller).pipe(Effect.provide(Vaults.layer(env.USER_VAULT)))
  );

// The public API's request limits: the shared invalid-credential limit,
// skipped where the edge proxy already charged the request (`EdgeHandoff`),
// and each caller's own exact limit in their vault, charged every time.

const charged = (charge: EdgeHandoff["charge"]): EdgeHandoff => ({ charge });

const envWith = (fields: Partial<Env>) =>
  ({
    GLOBAL_DB: fakeD1(migratedGlobalDb()),
    ...fields,
  }) as Env;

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

  test("refuses once the shared limit is spent", async () => {
    const spent = limiter(false);
    const refusal = await limitInvalidAuth(
      envWith({ INVALID_AUTH_LIMITER: spent.binding }),
      null
    );
    expect(spent.keys).toEqual(["public-api-invalid-auth"]);
    expect(refusal).toMatchObject({
      body: { code: "RATE_LIMITED", error: "Too many requests" },
      headers: { "RateLimit-Limit": "60", "Retry-After": "1" },
      status: 429,
    });
  });

  test("charges nothing the edge charged", async () => {
    const spent = limiter(false);
    expect(
      await limitInvalidAuth(
        envWith({ INVALID_AUTH_LIMITER: spent.binding }),
        charged("unknown_credential")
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

  test("charges the caller's own bucket on every request", async () => {
    const open = vaults({ ok: true });
    const env = envWith({ USER_VAULT: open.USER_VAULT });
    expect(await limitApiRequest(env, caller)).toBeNull();
    expect(await limitApiRequest(env, caller)).toBeNull();
    expect(open.charged).toEqual([
      { key: "key:apikey_1", teakUserId: "teak_user_1" },
      { key: "key:apikey_1", teakUserId: "teak_user_1" },
    ]);
  });

  test("answers 429 with when to retry once the bucket is empty", async () => {
    const empty = vaults({ ok: false, retryAt: Date.now() + 2500 });
    const refusal = await limitApiRequest(
      envWith({ USER_VAULT: empty.USER_VAULT }),
      caller
    );
    expect(refusal).toMatchObject({
      headers: { "RateLimit-Limit": "120", "Retry-After": "3" },
      status: 429,
    });
  });
});
