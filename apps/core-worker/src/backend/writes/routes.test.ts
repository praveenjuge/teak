import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { Effect } from "effect";
import { createApp } from "../app";
import type { Env } from "../env";
import { insertKey } from "../global/apiKeys";
import * as globalSchema from "../global/schema";
import type { ReadCall } from "../reads/serve";
import { serveRead } from "../reads/serve";
import { CLIENT_ID, fakeAuthKit } from "../test/authKit";
import {
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../test/vaultScenario";
import { documents } from "../test/writeCalls";
import * as vault from "../vault/schema";
import { serveWrite, type WriteCall } from "./serve";

// The write routes through the whole app, with writes on (as on a local
// an app mutation runs in the session's vault, a `/v1` write in the vault of
// the API key's owner.

const authKit = await fakeAuthKit();
let world: Scenario;
const vaults: string[] = [];

beforeEach(async () => {
  world = await scenario();
  await world.put("users", [userDoc()]);
  vaults.length = 0;
});

const env = (extra: Partial<Env> = {}) =>
  ({
    WORKOS_CLIENT_ID: CLIENT_ID,
    GLOBAL_DB: world.d1,
    USER_VAULT: {
      getByName: (name: string) => {
        vaults.push(name);
        return {
          serveRead: (call: ReadCall) =>
            serveRead(world.stores, world.env, call),
          serveWrite: (call: WriteCall) =>
            serveWrite(world.writeStores, world.env, call),
          // The caller's own `/v1` limit, never spent in these tests.
          chargeApiRequest: () => Promise.resolve({ ok: true }),
        };
      },
    },
    ...extra,
  }) as unknown as Env;

const app = createApp({ keySet: () => authKit.keySet });

const appWrite = async (
  path: string,
  body: unknown,
  extra: Partial<Env> = {}
) =>
  await app.fetch(
    new Request(`https://teak-api.test${path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${await authKit.sign()}` },
      body: JSON.stringify(body),
    }),
    env(extra)
  );

describe("POST /app/<mutation>", () => {
  test("runs a card write in the session's vault", async () => {
    const response = await appWrite("/app/cards/createCard", {
      content: "Saved through the route",
    });
    expect(response.status).toBe(200);
    expect(vaults).toEqual([TEAK_USER]);
    expect(documents(world, vault.cards).map((card) => card.content)).toEqual([
      "Saved through the route",
    ]);
  });
});

describe("/v1 writes", () => {
  test("takes an API key D1 holds", async () => {
    const { key } = await Effect.runPromise(
      insertKey(drizzle(world.d1, { schema: globalSchema }), {
        name: "Default API key",
        now: Date.now(),
        ownerId: TEAK_USER,
        scopes: ["full_access"],
      })
    );
    const created = await app.request(
      "/v1/cards",
      {
        method: "POST",
        headers: { Authorization: `Bearer ${key}` },
        body: JSON.stringify({ content: "From a key" }),
      },
      env()
    );
    expect(created.status).toBe(200);
    const db = drizzle(world.d1, { schema: globalSchema });
    const [row] = await db.select().from(globalSchema.apiKeys);
    expect(row?.lastUsedAt).toBeNumber();
    await db
      .update(globalSchema.apiKeys)
      .set({ status: "revoked" })
      .where(eq(globalSchema.apiKeys.id, row?.id ?? ""));
    const refused = await app.request(
      "/v1/cards",
      { headers: { Authorization: `Bearer ${key}` } },
      env()
    );
    expect(refused.status).toBe(401);
    expect(await refused.json()).toEqual({
      code: "INVALID_API_KEY",
      error: "Invalid or revoked API key",
    });
  });

  test("refuses a missing or malformed credential", async () => {
    const missing = await app.request("/v1/cards", {}, env());
    expect(missing.status).toBe(401);
    expect(((await missing.json()) as { code: string }).code).toBe(
      "UNAUTHORIZED"
    );
    const malformed = await app.request(
      "/v1/cards",
      { headers: { Authorization: "Bearer not-a-key" } },
      env()
    );
    expect(((await malformed.json()) as { code: string }).code).toBe(
      "INVALID_API_KEY"
    );
  });

  test("refuses a key D1 doesn't hold", async () => {
    const refused = await app.request(
      "/v1/cards",
      {
        headers: {
          Authorization: `Bearer teakapi_secret_live_deadbeef_${"1".repeat(64)}`,
        },
      },
      env()
    );
    expect(refused.status).toBe(401);
    expect(await refused.json()).toEqual({
      code: "INVALID_API_KEY",
      error: "Invalid or revoked API key",
    });
  });
});

describe("/v1 with a Teak app's session", () => {
  const keyFor = async () =>
    (
      await Effect.runPromise(
        insertKey(drizzle(world.d1, { schema: globalSchema }), {
          name: "Default API key",
          now: Date.now(),
          ownerId: TEAK_USER,
          scopes: ["full_access"],
        })
      )
    ).key;

  test("saves a card in the session's vault", async () => {
    const created = await app.request(
      "/v1/cards",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${await authKit.sign()}`,
          "Teak-Client": "android",
        },
        body: JSON.stringify({ content: "From the Android app" }),
      },
      env()
    );
    expect(created.status).toBe(200);
    expect(vaults).toEqual([TEAK_USER]);
    expect(documents(world, vault.cards)).toMatchObject([
      { content: "From the Android app" },
    ]);
  });

  test("account operations take a session and refuse an API key", async () => {
    const bySession = await app.request(
      "/v1/api-keys",
      {
        method: "POST",
        headers: { Authorization: `Bearer ${await authKit.sign()}` },
        body: JSON.stringify({ name: "Script" }),
      },
      env()
    );
    expect(bySession.status).toBe(201);
    const byKey = await app.request(
      "/v1/api-keys",
      { headers: { Authorization: `Bearer ${await keyFor()}` } },
      env()
    );
    expect(byKey.status).toBe(403);
    expect(((await byKey.json()) as { code: string }).code).toBe(
      "SESSION_REQUIRED"
    );
  });

  test("the sign-in settings need no sign-in", async () => {
    const config = await app.request("/v1/auth/config", {}, env());
    expect(config.status).toBe(200);
    expect(await config.json()).toMatchObject({
      primary: "workos",
      minimumAppVersions: {
        android: expect.any(String),
        apple: expect.any(String),
      },
    });
  });

  test("bootstrap answers for a session that already has an account", async () => {
    const answer = await app.request(
      "/v1/me/bootstrap",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${await authKit.sign({ email: "reader@example.com" })}`,
        },
        body: JSON.stringify({ platform: "android" }),
      },
      env()
    );
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({
      status: "ok",
      teakUserId: TEAK_USER,
    });
  });
});
