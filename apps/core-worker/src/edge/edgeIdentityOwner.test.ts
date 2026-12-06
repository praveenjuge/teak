import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { Env } from "../backend/env";
import { insertKey } from "../backend/global/apiKeys";
import * as globalSchema from "../backend/global/schema";
import { USER_ID } from "../backend/test/authKit";
import {
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../backend/test/vaultScenario";
import { edgeIdentityOwner } from "./edgeIdentity";

// The edge proxy's rate-limit identity: the owner the backend would take the
// credential for, read from D1 without writing anything.

let world: Scenario;

beforeEach(async () => {
  world = await scenario();
  await world.put("users", [userDoc()]);
});

const env = () => ({ GLOBAL_DB: world.d1 }) as unknown as Env;
const db = () => drizzle(world.d1, { schema: globalSchema });

const newKey = async (scopes = ["full_access"]) =>
  (
    await insertKey(db(), {
      name: "Default API key",
      now: Date.now(),
      ownerId: TEAK_USER,
      scopes,
    })
  ).key;

const keyRow = async () => {
  const [row] = await db().select().from(globalSchema.apiKeys);
  return row;
};

describe("API keys", () => {
  test("names the owner of a key the backend made, and writes nothing", async () => {
    const key = await newKey();
    const before = await keyRow();

    expect(await edgeIdentityOwner(env(), { apiKey: key })).toBe(TEAK_USER);
    expect(await keyRow()).toEqual(before);
    expect(before?.lastUsedAt).toBeNull();
  });

  test("names no one for a revoked, unknown or malformed key", async () => {
    const key = await newKey();
    await db()
      .update(globalSchema.apiKeys)
      .set({ status: "revoked" })
      .where(eq(globalSchema.apiKeys.lookupPrefix, key.split("_")[3] ?? ""));

    expect(await edgeIdentityOwner(env(), { apiKey: key })).toBeNull();
    expect(
      await edgeIdentityOwner(env(), {
        apiKey: `teakapi_secret_live_abcd1234_${"f".repeat(64)}`,
      })
    ).toBeNull();
    expect(await edgeIdentityOwner(env(), { apiKey: "not-a-key" })).toBeNull();
  });

  test("names no one for a key /v1 won't take", async () => {
    const key = await newKey(["read_only"]);
    expect(await edgeIdentityOwner(env(), { apiKey: key })).toBeNull();
  });

  test("names no one for a key whose owner is being deleted", async () => {
    const key = await newKey();
    await db()
      .update(globalSchema.users)
      .set({ deletionStartedAt: Date.now() })
      .where(eq(globalSchema.users.teakUserId, TEAK_USER));
    expect(await edgeIdentityOwner(env(), { apiKey: key })).toBeNull();
  });

  test("leaves an expired key's status for /v1 to write", async () => {
    const key = await newKey();
    await db()
      .update(globalSchema.apiKeys)
      .set({ expiresAt: Date.now() - 1000 });
    expect(await edgeIdentityOwner(env(), { apiKey: key })).toBeNull();
    expect((await keyRow())?.status).toBe("active");
  });
});

describe("WorkOS users", () => {
  test("names the Teak user a WorkOS user signs in as", async () => {
    expect(await edgeIdentityOwner(env(), { workosUserId: USER_ID })).toBe(
      TEAK_USER
    );
  });

  test("names no one for a WorkOS user with no Teak account", async () => {
    expect(
      await edgeIdentityOwner(env(), { workosUserId: "user_nobody" })
    ).toBeNull();
  });
});

test("ignores a lookup that isn't one", async () => {
  for (const lookup of [
    null,
    {},
    { apiKey: "" },
    { apiKey: "x".repeat(257) },
    { workosUserId: "not a user" },
    { apiKey: "a", workosUserId: USER_ID },
  ]) {
    expect(await edgeIdentityOwner(env(), lookup)).toBeNull();
  }
});
