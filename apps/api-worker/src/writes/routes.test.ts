import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createApp } from "../app";
import { clearV1Callers } from "../auth/v1Caller";
import type { Env } from "../env";
import type { ReadCall } from "../reads/serve";
import { serveRead } from "../reads/serve";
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
// vault of the caller Convex vouches for, and a shadow call never writes.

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

/** Convex's `/v1/me`, which vouches for `key-ok` only. */
const fakeConvex = () => {
  const calls: string[] = [];
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(url);
    const authorization = new Headers(init?.headers).get("Authorization");
    return Promise.resolve(
      authorization === "Bearer key-ok"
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

  test("serves no write where writes are off, nor one not ported", async () => {
    const off = await appWrite(
      "/app/cards/createCard",
      { content: "x" },
      { TEAK_API_SERVES_WRITES: undefined }
    );
    expect(off.status).toBe(501);
    const notPorted = await appWrite("/app/folders/createFolder", {
      name: "x",
    });
    expect(notPorted.status).toBe(501);
    expect(documents(world, vault.cards)).toEqual([]);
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
  test("takes the caller Convex vouches for, once a minute per key", async () => {
    const calls = fakeConvex();
    const created = await app.request(
      "/v1/cards",
      {
        method: "POST",
        headers: { Authorization: "Bearer key-ok" },
        body: JSON.stringify({ content: "From the API" }),
      },
      env()
    );
    expect(created.status).toBe(200);
    const { cardId } = (await created.json()) as { cardId: string };
    const read = await app.request(
      `/v1/cards/${cardId}`,
      { headers: { Authorization: "Bearer key-ok" } },
      env()
    );
    expect(read.status).toBe(200);
    expect(calls).toEqual([`${CONVEX_SITE}/v1/me`]);
    const trashed = await app.request(
      `/v1/cards/${cardId}`,
      { method: "DELETE", headers: { Authorization: "Bearer key-ok" } },
      env()
    );
    expect(trashed.status).toBe(204);
    expect(await trashed.text()).toBe("");
  });

  test("passes Convex's refusal on", async () => {
    fakeConvex();
    const refused = await app.request(
      "/v1/cards",
      { headers: { Authorization: "Bearer key-revoked" } },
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
        headers: { Authorization: "Bearer key-ok" },
        body: JSON.stringify({ content: "x" }),
      },
      env({ TEAK_API_SERVES_WRITES: undefined })
    );
    expect(response.status).toBe(501);
  });
});
