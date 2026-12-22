import { beforeEach, describe, expect, it } from "@teak/effect-test";
import { Effect } from "effect";
import { createApp } from "../../app";
import type { Env } from "../../env";
import { CLIENT_ID, fakeAuthKit } from "../../test/authKit";
import { type Scenario, scenario, userDoc } from "../../test/vaultScenario";
import { serveWrite, type WriteCall } from "../../writes/serve";
import { type ReadCall, serveRead } from "../serve";

const authKit = await Effect.runPromise(fakeAuthKit());
let world: Scenario;
let failRead = false;
let vaultCalls = 0;

beforeEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      world = yield* scenario();
      yield* world.put("users", [userDoc()]);
      failRead = false;
      vaultCalls = 0;
    })
  )
);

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

const call = Effect.fnUntraced(function* (
  method: string,
  path: string,
  init: { body?: string; headers?: Record<string, string> } = {}
) {
  const response = yield* Effect.flatMap(
    Effect.promise(() => authKit.sign()),
    (token) =>
      Effect.promise(() =>
        app.request(
          path,
          {
            method,
            body: init.body,
            headers: {
              Authorization: `Bearer ${token}`,
              ...init.headers,
            },
          },
          env()
        )
      )
  );
  return {
    status: response.status,
    body: yield* Effect.promise(() => response.json()),
  };
});

describe("/v1 through the HttpApi contract", () => {
  it.live("routes a path with parameters to its operation", () =>
    Effect.gen(function* () {
      expect(yield* call("GET", "/v1/folders/abc")).toEqual({
        status: 404,
        body: { code: "NOT_FOUND", error: "Folder not found" },
      });
    })
  );

  it.live(
    "refuses a query as the vault would, and reads it as the vault does",
    () =>
      Effect.gen(function* () {
        expect(yield* call("GET", "/v1/cards?limit=abc")).toEqual({
          status: 400,
          body: {
            code: "INVALID_INPUT",
            error:
              "Query parameter `limit` must be a whole number from 1 to 100",
          },
        });
        expect((yield* call("GET", "/v1/cards?limit=5")).status).toBe(200);
        for (const query of ["mode=", "sort=%20", "limit=500", "q=a&q=b"]) {
          expect((yield* call("GET", `/v1/cards?${query}`)).status).toBe(200);
        }
        expect(vaultCalls).toBe(5);
        expect(yield* call("GET", "/v1/cards?mode=fast")).toEqual({
          status: 400,
          body: {
            code: "INVALID_INPUT",
            error:
              "Query parameter `mode` must be `hybrid`, `keyword` or `semantic`",
          },
        });
        expect(vaultCalls).toBe(5);
      })
  );

  it.live("says a missing parameter is required, and what a time takes", () =>
    Effect.gen(function* () {
      expect(yield* call("GET", "/v1/cards/changes")).toEqual({
        status: 400,
        body: {
          code: "INVALID_INPUT",
          error: "Query parameter `since` is required",
        },
      });
      expect(yield* call("GET", "/v1/cards/changes?since=yesterday")).toEqual({
        status: 400,
        body: {
          code: "INVALID_INPUT",
          error: "Query parameter `since` must be a Unix time in milliseconds",
        },
      });
      expect(vaultCalls).toBe(0);
    })
  );

  it.live("a body keeps the vault's answer, whatever its content type", () =>
    Effect.gen(function* () {
      expect(
        yield* call("POST", "/v1/cards", {
          body: JSON.stringify({ content: 5 }),
        })
      ).toEqual({
        status: 400,
        body: { code: "INVALID_INPUT", error: "`content` must be a string" },
      });
      const saved = yield* call("POST", "/v1/cards", {
        body: JSON.stringify({ content: "Plain text type" }),
        headers: { "Content-Type": "text/plain" },
      });
      expect(saved.status).toBe(200);
    })
  );

  it.live("refuses a body the contract decodes without the vault", () =>
    Effect.gen(function* () {
      expect(yield* call("POST", "/v1/folders", { body: "{}" })).toEqual({
        status: 400,
        body: { code: "INVALID_INPUT", error: "Body must include `name`" },
      });
      expect(yield* call("POST", "/v1/folders", { body: "{" })).toEqual({
        status: 400,
        body: { code: "BAD_REQUEST", error: "Invalid JSON body" },
      });
      expect(vaultCalls).toBe(0);
      expect(
        (yield* call("POST", "/v1/folders", { body: '{"name":"Reading"}' }))
          .status
      ).toBe(201);
      expect(vaultCalls).toBe(1);
    })
  );

  it.live("refuses a missing credential before anything else", () =>
    Effect.gen(function* () {
      const response = yield* Effect.promise(() =>
        app.request("/v1/cards?limit=abc", {}, env())
      );
      expect(response.status).toBe(401);
    })
  );

  it.live("a vault that throws fails the route as it did", () =>
    Effect.gen(function* () {
      failRead = true;
      const response = yield* Effect.flatMap(
        Effect.promise(() => authKit.sign()),
        (token) =>
          Effect.promise(() =>
            app.request(
              "/v1/cards",
              { headers: { Authorization: `Bearer ${token}` } },
              env()
            )
          )
      );
      expect(response.status).toBe(500);
    })
  );
});
