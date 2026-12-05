import { describe, expect, test } from "bun:test";
import { registerAccount, setAccountBackend } from "./router/accounts";
import { fakeD1, migratedGlobalDb } from "./test/storage";
import {
  servesAllWrites,
  servesAnyWrites,
  servesWritesFor,
} from "./writeAccess";

// Whom teak-api takes writes for: everyone (local stacks), or exactly the
// accounts the routing table puts on teak-api.

const envWith = (vars: Record<string, string> = {}) => ({
  GLOBAL_DB: fakeD1(migratedGlobalDb()),
  ...vars,
});

describe("write access", () => {
  test("the all-accounts switch covers every account", async () => {
    const env = envWith({ TEAK_API_SERVES_WRITES: "true" });
    expect(servesAllWrites(env)).toBe(true);
    expect(await servesWritesFor(env, "teak_anyone")).toBe(true);
    expect(await servesWritesFor(env, null)).toBe(true);
    expect(await servesAnyWrites(env)).toBe(true);
  });

  test("writes follow the routing table, and no one signed out", async () => {
    const env = envWith();
    expect(await servesAnyWrites(env)).toBe(false);
    for (const id of ["teak_convex", "teak_moving", "teak_moved"]) {
      await registerAccount(env.GLOBAL_DB, {
        backend: "convex",
        teakUserId: id,
        workosUserId: null,
      });
    }
    await setAccountBackend(env.GLOBAL_DB, "teak_moving", {
      from: ["convex"],
      to: "moving",
    });
    expect(await servesAnyWrites(env)).toBe(false);
    await setAccountBackend(env.GLOBAL_DB, "teak_moved", {
      from: ["convex"],
      to: "cloudflare",
    });
    expect(await servesAnyWrites(env)).toBe(true);
    expect(await servesWritesFor(env, "teak_moved")).toBe(true);
    expect(await servesWritesFor(env, "teak_moving")).toBe(false);
    expect(await servesWritesFor(env, "teak_convex")).toBe(false);
    expect(await servesWritesFor(env, "teak_unknown")).toBe(false);
    expect(await servesWritesFor(env, null)).toBe(false);
  });

  test("new accounts born here count as some writes", async () => {
    expect(
      await servesAnyWrites(envWith({ NEW_ACCOUNT_BACKEND: "cloudflare" }))
    ).toBe(true);
    expect(
      await servesAnyWrites(envWith({ TEAK_API_SERVES_WRITES: "1" }))
    ).toBe(false);
  });
});
