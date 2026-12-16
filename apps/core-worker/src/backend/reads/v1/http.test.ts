import { beforeEach, describe, expect, test } from "bun:test";
import { createApp } from "../../app";
import type { Env } from "../../env";
import { CLIENT_ID, fakeAuthKit } from "../../test/authKit";
import { type Scenario, scenario, userDoc } from "../../test/vaultScenario";
import { serveWrite, type WriteCall } from "../../writes/serve";
import { type ReadCall, serveRead } from "../serve";

const authKit = await fakeAuthKit();
let world: Scenario;
let failRead = false;
let vaultCalls = 0;

beforeEach(async () => {
  world = await scenario();
  await world.put("users", [userDoc()]);
  failRead = false;
  vaultCalls = 0;
});

const env = () =>
  ({
    WORKOS_CLIENT_ID: CLIENT_ID,
    GLOBAL_DB: world.d1,
    USER_VAULT: {
      getByName: () => {
        vaultCalls += 1;
        return {
          serveRead: (call: ReadCall) => {
            if (failRead) {
              throw new Error("vault down");
            }
            return serveRead(world.stores, world.env, call);
          },
          serveWrite: (call: WriteCall) =>
            serveWrite(world.writeStores, world.env, call),
        };
      },
    },
  }) as unknown as Env;

const app = createApp({ keySet: () => authKit.keySet });

const call = async (
  method: string,
  path: string,
  init: { body?: string; headers?: Record<string, string> } = {}
) => {
  const response = await app.request(
    path,
    {
      method,
      body: init.body,
      headers: {
        Authorization: `Bearer ${await authKit.sign()}`,
        ...init.headers,
      },
    },
    env()
  );
  return { status: response.status, body: await response.json() };
};

describe("/v1 through the HttpApi contract", () => {
  test("routes a path with parameters to its operation", async () => {
    expect(await call("GET", "/v1/folders/abc")).toEqual({
      status: 404,
      body: { code: "NOT_FOUND", error: "Folder not found" },
    });
  });

  test("refuses a query as the vault would, and reads it as the vault does", async () => {
    expect(await call("GET", "/v1/cards?limit=abc")).toEqual({
      status: 400,
      body: {
        code: "INVALID_INPUT",
        error: "Query parameter `limit` must be a whole number from 1 to 100",
      },
    });
    expect((await call("GET", "/v1/cards?limit=5")).status).toBe(200);
    for (const query of ["mode=", "sort=%20", "limit=500", "q=a&q=b"]) {
      expect((await call("GET", `/v1/cards?${query}`)).status).toBe(200);
    }
    expect(vaultCalls).toBe(5);
    expect(await call("GET", "/v1/cards?mode=fast")).toEqual({
      status: 400,
      body: {
        code: "INVALID_INPUT",
        error:
          "Query parameter `mode` must be `hybrid`, `keyword` or `semantic`",
      },
    });
    expect(vaultCalls).toBe(5);
  });

  test("says a missing parameter is required, and what a time takes", async () => {
    expect(await call("GET", "/v1/cards/changes")).toEqual({
      status: 400,
      body: {
        code: "INVALID_INPUT",
        error: "Query parameter `since` is required",
      },
    });
    expect(await call("GET", "/v1/cards/changes?since=yesterday")).toEqual({
      status: 400,
      body: {
        code: "INVALID_INPUT",
        error: "Query parameter `since` must be a Unix time in milliseconds",
      },
    });
    expect(vaultCalls).toBe(0);
  });

  test("a body keeps the vault's answer, whatever its content type", async () => {
    expect(
      await call("POST", "/v1/cards", { body: JSON.stringify({ content: 5 }) })
    ).toEqual({
      status: 400,
      body: { code: "INVALID_INPUT", error: "`content` must be a string" },
    });
    const saved = await call("POST", "/v1/cards", {
      body: JSON.stringify({ content: "Plain text type" }),
      headers: { "Content-Type": "text/plain" },
    });
    expect(saved.status).toBe(200);
  });

  test("refuses a body the contract decodes without the vault", async () => {
    expect(await call("POST", "/v1/folders", { body: "{}" })).toEqual({
      status: 400,
      body: { code: "INVALID_INPUT", error: "Body must include `name`" },
    });
    expect(await call("POST", "/v1/folders", { body: "{" })).toEqual({
      status: 400,
      body: { code: "BAD_REQUEST", error: "Invalid JSON body" },
    });
    expect(vaultCalls).toBe(0);
    expect(
      (await call("POST", "/v1/folders", { body: '{"name":"Reading"}' })).status
    ).toBe(201);
    expect(vaultCalls).toBe(1);
  });

  test("refuses a missing credential before anything else", async () => {
    const response = await app.request("/v1/cards?limit=abc", {}, env());
    expect(response.status).toBe(401);
  });

  test("a vault that throws fails the route as it did", async () => {
    failRead = true;
    const response = await app.request(
      "/v1/cards",
      { headers: { Authorization: `Bearer ${await authKit.sign()}` } },
      env()
    );
    expect(response.status).toBe(500);
  });
});
