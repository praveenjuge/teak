import { describe, expect, test } from "bun:test";
import { sha256Hex } from "@teak/files-protocol";
import { fakeD1, migratedGlobalDb } from "../test/storage";
import {
  cloudflareAccountIds,
  readAccount,
  registerAccount,
  routeAccount,
  setAccountBackend,
} from "./accounts";

// The routing table: which backend serves the account a request names.

const setup = (vars: Record<string, string> = {}) => {
  const sqlite = migratedGlobalDb();
  const env = { GLOBAL_DB: fakeD1(sqlite), ...vars };
  const copyUser = (
    teakUserId: string,
    workosUserId: string,
    email: string
  ) => {
    sqlite
      .prepare(
        "INSERT INTO users (id, creation_time, teak_user_id, workos_user_id, email, email_verified) VALUES (?, 1, ?, ?, ?, 1)"
      )
      .run(`k57${teakUserId}`, teakUserId, workosUserId, email);
    // Save by email on, so the sender finds the account.
    sqlite
      .prepare(
        "INSERT INTO inbound_email_settings (id, creation_time, user_id, enabled, created_at, updated_at) VALUES (?, 1, ?, 1, 1, 1)"
      )
      .run(`k57in${teakUserId}`, teakUserId);
  };
  const copyKey = (owner: string, hash: string) =>
    sqlite
      .prepare(
        `INSERT INTO api_keys (id, creation_time, hash, lookup_prefix, key_prefix, type, env, owner_id, name, scopes, tags, status)
         VALUES (?, 1, ?, 'x', 'teak', 'secret', 'live', ?, 'k', '[]', '[]', 'active')`
      )
      .run(`key_${owner}`, hash, owner);
  return { copyKey, copyUser, env };
};

describe("routing table", () => {
  test("a row names its backend by any key that finds it", async () => {
    const { copyKey, copyUser, env } = setup();
    copyUser("teak_moved", "user_moved", "moved@example.com");
    await registerAccount(env.GLOBAL_DB, {
      backend: "convex",
      teakUserId: "teak_moved",
      workosUserId: "user_moved",
    });
    await setAccountBackend(env.GLOBAL_DB, "teak_moved", {
      from: ["convex"],
      to: "cloudflare",
    });
    const hash = await sha256Hex("teak_sk_live_moved");
    copyKey("teak_moved", hash);
    const want = {
      backend: "cloudflare",
      known: true,
      teakUserId: "teak_moved",
    };
    expect(await routeAccount(env, { teakUserId: "teak_moved" })).toEqual(want);
    expect(await routeAccount(env, { workosUserId: "user_moved" })).toEqual(
      want
    );
    expect(await routeAccount(env, { apiKeyHash: hash })).toEqual(want);
    expect(await routeAccount(env, { sender: "Moved@Example.com" })).toEqual(
      want
    );
  });

  test("a copied account without a row stays on Convex", async () => {
    const { copyUser, env } = setup({ NEW_ACCOUNT_BACKEND: "cloudflare" });
    copyUser("teak_copied", "user_copied", "copied@example.com");
    expect(await routeAccount(env, { workosUserId: "user_copied" })).toEqual({
      backend: "convex",
      known: true,
      teakUserId: "teak_copied",
    });
    expect(await routeAccount(env, { teakUserId: "teak_copied" })).toEqual({
      backend: "convex",
      known: true,
      teakUserId: "teak_copied",
    });
  });

  test("an unknown account goes where the default says", async () => {
    const convex = setup().env;
    const cloudflare = setup({ NEW_ACCOUNT_BACKEND: "cloudflare" }).env;
    for (const key of [
      { workosUserId: "user_new" },
      { apiKeyHash: "0".repeat(64) },
      { none: true as const },
    ]) {
      expect((await routeAccount(convex, key)).backend).toBe("convex");
      expect(await routeAccount(cloudflare, key)).toMatchObject({
        backend: "cloudflare",
        known: false,
      });
    }
    // Save by email: a sender D1 doesn't know is Convex's to find.
    expect(
      (await routeAccount(cloudflare, { sender: "stranger@example.com" }))
        .backend
    ).toBe("convex");
  });

  test("registering never overwrites a row", async () => {
    const { env } = setup();
    const account = { teakUserId: "teak_a", workosUserId: "user_a" };
    expect(
      await registerAccount(env.GLOBAL_DB, { ...account, backend: "convex" })
    ).toBe(true);
    expect(
      await registerAccount(env.GLOBAL_DB, {
        ...account,
        backend: "cloudflare",
      })
    ).toBe(false);
    expect((await readAccount(env.GLOBAL_DB, "teak_a"))?.backend).toBe(
      "convex"
    );
  });

  test("a backend change only applies from the state it expects", async () => {
    const { env } = setup();
    await registerAccount(env.GLOBAL_DB, {
      backend: "convex",
      teakUserId: "teak_a",
      workosUserId: null,
    });
    const db = env.GLOBAL_DB;
    expect(
      await setAccountBackend(db, "teak_a", {
        from: ["convex"],
        holder: "move_1",
        to: "moving",
      })
    ).toBe(true);
    // Another move can't take it, nor commit it under another holder.
    expect(
      await setAccountBackend(db, "teak_a", { from: ["convex"], to: "moving" })
    ).toBe(false);
    expect(
      await setAccountBackend(db, "teak_a", {
        from: ["moving"],
        moveId: "move_2",
        to: "cloudflare",
      })
    ).toBe(false);
    expect(
      await setAccountBackend(db, "teak_a", {
        from: ["moving"],
        moveId: "move_1",
        to: "cloudflare",
      })
    ).toBe(true);
    expect(await readAccount(db, "teak_a")).toMatchObject({
      backend: "cloudflare",
      move_id: null,
    });
    expect(await cloudflareAccountIds(db, null, 10)).toEqual(["teak_a"]);
    expect(await cloudflareAccountIds(db, "teak_a", 10)).toEqual([]);
  });
});
