import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { createApp } from "../app";
import { clearV1Callers } from "../auth/v1Caller";
import type { Env } from "../env";
import { insertKey } from "../global/apiKeys";
import * as globalSchema from "../global/schema";
import type { ReadCall } from "../reads/serve";
import { serveRead } from "../reads/serve";
import { registerAccount, setAccountBackend } from "../router/accounts";
import { asShadowRead } from "../shadow/caller";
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
// stack): an app mutation runs in the session's vault, a `/v1` write in the
// vault of the API key's owner (or, for a key D1 doesn't hold yet, the
// caller Convex vouches for), and a shadow call never writes.

const authKit = await fakeAuthKit();
const CONVEX_SITE = "https://convex.example.test";
let world: Scenario;
const vaults: string[] = [];
const realFetch = globalThis.fetch;

beforeEach(async () => {
  world = await scenario();
  await world.put("users", [userDoc()]);
  vaults.length = 0;
  clearV1Callers();
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

const env = (extra: Partial<Env> = {}) =>
  ({
    WORKOS_CLIENT_ID: CLIENT_ID,
    GLOBAL_DB: world.d1,
    CONVEX_SITE_URL: CONVEX_SITE,
    TEAK_API_SERVES_WRITES: "true",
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

/** A well-formed key D1 doesn't hold, which only Convex knows. */
const CONVEX_KEY = `teakapi_secret_live_c0ffee00_${"0".repeat(64)}`;

/** Convex's `/v1/me`, which vouches for `CONVEX_KEY` only. */
const fakeConvex = () => {
  const calls: string[] = [];
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(url);
    const authorization = new Headers(init?.headers).get("Authorization");
    return Promise.resolve(
      authorization === `Bearer ${CONVEX_KEY}`
        ? Response.json({
            data: { id: TEAK_USER, email: "reader@example.com" },
          })
        : Response.json(
            { code: "UNAUTHORIZED", error: "Invalid API key" },
            { status: 401 }
          )
    );
  }) as typeof fetch;
  return calls;
};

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

  test("serves no write where writes are off", async () => {
    const off = await appWrite(
      "/app/cards/createCard",
      { content: "x" },
      { TEAK_API_SERVES_WRITES: undefined }
    );
    expect(off.status).toBe(501);
    const exportOff = await appWrite(
      "/app/dataExport/startExport",
      {},
      { TEAK_API_SERVES_WRITES: undefined }
    );
    expect(exportOff.status).toBe(501);
    expect(documents(world, vault.cards)).toEqual([]);
    expect(documents(world, vault.exportJobs)).toEqual([]);
  });

  test("never writes for a shadow call", async () => {
    const response = await app.fetch(
      asShadowRead(
        new Request("https://teak-api.test/app/cards/createCard", {
          method: "POST",
          headers: { Authorization: `Bearer ${await authKit.sign()}` },
          body: JSON.stringify({ content: "x" }),
        }),
        TEAK_USER
      ),
      env()
    );
    expect(response.status).toBe(501);
    expect(documents(world, vault.cards)).toEqual([]);
  });
});

describe("/v1 with writes on", () => {
  test("takes an API key D1 holds, without asking Convex", async () => {
    const calls = fakeConvex();
    const { key } = await insertKey(
      drizzle(world.d1, { schema: globalSchema }),
      {
        name: "Default API key",
        now: Date.now(),
        ownerId: TEAK_USER,
        scopes: ["full_access"],
      }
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
    expect(calls).toEqual([]);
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
    expect(calls).toEqual([]);
  });

  test("refuses a missing or malformed credential", async () => {
    fakeConvex();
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

  test("asks Convex for a key D1 doesn't hold yet, once a minute per key", async () => {
    const calls = fakeConvex();
    const created = await app.request(
      "/v1/cards",
      {
        method: "POST",
        headers: { Authorization: `Bearer ${CONVEX_KEY}` },
        body: JSON.stringify({ content: "From the API" }),
      },
      env()
    );
    expect(created.status).toBe(200);
    const { cardId } = (await created.json()) as { cardId: string };
    const read = await app.request(
      `/v1/cards/${cardId}`,
      { headers: { Authorization: `Bearer ${CONVEX_KEY}` } },
      env()
    );
    expect(read.status).toBe(200);
    expect(calls).toEqual([`${CONVEX_SITE}/v1/me`]);
    const trashed = await app.request(
      `/v1/cards/${cardId}`,
      { method: "DELETE", headers: { Authorization: `Bearer ${CONVEX_KEY}` } },
      env()
    );
    expect(trashed.status).toBe(204);
    expect(await trashed.text()).toBe("");
  });

  test("passes Convex's refusal on", async () => {
    fakeConvex();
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
      code: "UNAUTHORIZED",
      error: "Invalid API key",
    });
  });

  test("serves no /v1 write where writes are off", async () => {
    fakeConvex();
    const response = await app.request(
      "/v1/cards",
      {
        method: "POST",
        headers: { Authorization: `Bearer ${CONVEX_KEY}` },
        body: JSON.stringify({ content: "x" }),
      },
      env({ TEAK_API_SERVES_WRITES: undefined })
    );
    expect(response.status).toBe(501);
  });
});

describe("writes for accounts on teak-api only", () => {
  const mintKey = async () =>
    (
      await insertKey(drizzle(world.d1, { schema: globalSchema }), {
        name: "Default API key",
        now: Date.now(),
        ownerId: TEAK_USER,
        scopes: ["full_access"],
      })
    ).key;
  const v1Create = async (key: string, extra: Partial<Env>) =>
    await app.request(
      "/v1/cards",
      {
        method: "POST",
        headers: { Authorization: `Bearer ${key}` },
        body: JSON.stringify({ content: "From a listed account" }),
      },
      env(extra)
    );
  const dark: Partial<Env> = { TEAK_API_SERVES_WRITES: undefined };
  const routeTo = async (backend: "convex" | "cloudflare") => {
    await registerAccount(world.d1, {
      backend: "convex",
      teakUserId: TEAK_USER,
      workosUserId: null,
    });
    await setAccountBackend(world.d1, TEAK_USER, {
      from: ["convex", "moving", "cloudflare"],
      to: backend,
    });
  };

  test("an account on teak-api writes, and one on Convex is refused", async () => {
    fakeConvex();
    const key = await mintKey();
    expect((await v1Create(key, dark)).status).toBe(501);
    await routeTo("cloudflare");
    expect((await v1Create(key, dark)).status).toBe(200);
    expect(
      (
        await appWrite(
          "/app/cards/createCard",
          { content: "From the app" },
          dark
        )
      ).status
    ).toBe(200);
    await routeTo("convex");
    expect((await v1Create(key, dark)).status).toBe(501);
    expect(
      (await appWrite("/app/cards/createCard", { content: "Refused" }, dark))
        .status
    ).toBe(501);
    expect(
      documents(world, vault.cards)
        .map((card) => card.content)
        .sort()
    ).toEqual(["From a listed account", "From the app"]);
  });
});
