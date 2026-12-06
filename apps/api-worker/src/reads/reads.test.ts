import { beforeAll, describe, expect, test } from "bun:test";
import { PUBLIC_API_CORS_HEADERS } from "@teak/convex/shared/publicApiHeaders";
import { createApp } from "../app";
import type { Env } from "../env";
import { CLIENT_ID, fakeAuthKit } from "../test/authKit";
import {
  doc,
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../test/vaultScenario";
import { type ReadCall, serveRead } from "./serve";

// The read routes through the whole app: the AuthKit session picks the
// caller's vault and the app API query runs there and answers as Convex
// does. src/writes/routes.test.ts has the writes.

const authKit = await fakeAuthKit();
let world: Scenario;
const vaults: string[] = [];
const [olderCard, newerCard] = [
  doc("cards", {
    userId: TEAK_USER,
    content: "Older note",
    type: "text",
    savedAt: 1000,
    createdAt: 1000,
    updatedAt: 1000,
  }),
  doc("cards", {
    userId: TEAK_USER,
    content: "Newer note",
    type: "text",
    savedAt: 2000,
    createdAt: 2000,
    updatedAt: 2000,
    tags: ["reading"],
  }),
];

beforeAll(async () => {
  world = await scenario();
  await world.put("users", [userDoc()]);
  await world.put("cards", [olderCard, newerCard]);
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
        };
      },
    },
    ...extra,
  }) as unknown as Env;

const app = createApp({ keySet: () => authKit.keySet });

const appCall = async (
  path: string,
  body: unknown,
  { token }: { token?: string } = {}
) => {
  const request = new Request(`https://teak-api.test${path}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token ?? (await authKit.sign())}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  return await app.fetch(request, env());
};

describe("POST /app/<query>", () => {
  test("runs the query in the caller's vault and answers its result", async () => {
    vaults.length = 0;
    const response = await appCall("/app/cards/getCards", {});
    expect(response.status).toBe(200);
    const answer = (await response.json()) as {
      content: string;
      _id: string;
    }[];
    expect(answer.map((card) => card.content)).toEqual([
      "Newer note",
      "Older note",
    ]);
    expect(answer[0]?._id).toBe(newerCard._id);
    expect(vaults).toEqual([TEAK_USER]);
  });

  test("answers Convex's own errors: arguments it refuses", async () => {
    const response = await appCall("/app/cards/getCard", {});
    expect(response.status).toBe(400);
    const body = (await response.json()) as { code: string; error: string };
    expect(body.code).toBe("INVALID_INPUT");
    expect(body.error.split("\n")[0]).toBe(
      "ArgumentValidationError: Object is missing the required field `id`. Consider wrapping the field validator in `v.optional(...)` if this is expected."
    );
  });

  test("tells a value of the wrong type from a missing one", async () => {
    const response = await appCall("/app/cards/getCard", { id: 5 });
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error: string };
    expect(body.error.split("\n")[0]).toBe(
      "ArgumentValidationError: Value does not match validator."
    );
  });

  test("refuses an ID that can't be a Convex ID, as `v.id` does", async () => {
    for (const id of ["", "not a card", "K".repeat(32)]) {
      const response = await appCall("/app/cards/getCard", { id });
      expect(response.status).toBe(400);
      const body = (await response.json()) as { code: string; error: string };
      expect(body.code).toBe("INVALID_INPUT");
      expect(body.error.split("\n")[0]).toBe(
        "ArgumentValidationError: Value does not match validator."
      );
    }
    const found = await appCall("/app/cards/getCard", { id: newerCard._id });
    expect(found.status).toBe(200);
  });

  test("answers with the app API's one set of CORS methods", async () => {
    const response = await appCall("/app/cards/getCards", {});
    expect(response.headers.get("access-control-allow-methods")).toBe(
      "POST, OPTIONS"
    );
  });

  test("answers a CORS preflight as the app API does", async () => {
    const response = await app.request(
      "/app/cards/getCards",
      { method: "OPTIONS" },
      env()
    );
    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(response.headers.get("access-control-allow-methods")).toBe(
      "POST, OPTIONS"
    );
  });

  test("reads as no one for a session with no Teak user", async () => {
    vaults.length = 0;
    const token = await authKit.sign({ sub: "user_01NOBODYHERE" });
    const response = await appCall("/app/cards/getCards", {}, { token });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([]);
    expect(vaults).toEqual(["__no_user__"]);
  });

  test("reads as no one signed out, as Convex does", async () => {
    for (const headers of [{}, { Authorization: "Bearer not-a-token" }]) {
      const signedOut = await app.request(
        "/app/cards/getCards",
        { method: "POST", body: "{}", headers },
        env()
      );
      expect(signedOut.status).toBe(200);
      expect(await signedOut.json()).toEqual([]);
    }
  });
});

describe("GET /openapi.json", () => {
  const servers = async (origin: string) => {
    const response = await app.request(`${origin}/openapi.json`, {}, env());
    expect(response.status).toBe(200);
    return ((await response.json()) as { servers: { url: string }[] }).servers
      .map((server) => server.url)
      .join(" ");
  };

  test("names the origin it was asked on", async () => {
    expect(await servers("http://localhost:7124")).toBe(
      "https://teakvault.com/api https://api.teakvault.com http://localhost:7124"
    );
  });

  test("leaves out the Core Worker's internal origin", async () => {
    expect(await servers("https://teak-api.internal")).toBe(
      "https://teakvault.com/api https://api.teakvault.com"
    );
  });
});

describe("GET /v1/<read>", () => {
  test("refuses a call without credentials", async () => {
    const response = await app.request("/v1/cards", {}, env());
    expect(response.status).toBe(401);
  });

  test("answers a CORS preflight as the public API does", async () => {
    const response = await app.request(
      "/v1/cards",
      { method: "OPTIONS" },
      env()
    );
    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(response.headers.get("access-control-allow-methods")).toBe(
      PUBLIC_API_CORS_HEADERS["Access-Control-Allow-Methods"]
    );
    expect(response.headers.get("x-request-id")).toBeTruthy();
  });
});
