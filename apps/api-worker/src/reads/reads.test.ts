import { beforeAll, describe, expect, test } from "bun:test";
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
// caller's vault, the app API query runs there and answers as Convex does,
// writes aren't served yet, and `/v1` answers only the shadow caller.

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
        return { serveRead: (call: ReadCall) => serveRead(world.homes, call) };
      },
    },
    ...extra,
  }) as unknown as Env;

const app = createApp({ keySet: () => authKit.keySet });

const appCall = async (
  path: string,
  body: unknown,
  { token, extra }: { token?: string; extra?: Partial<Env> } = {}
) =>
  app.request(
    path,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token ?? (await authKit.sign())}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    },
    env(extra)
  );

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

  test("reads as no one for a session with no Teak user", async () => {
    vaults.length = 0;
    const token = await authKit.sign({ sub: "user_01NOBODYHERE" });
    const response = await appCall("/app/cards/getCards", {}, { token });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([]);
    expect(vaults).toEqual(["__no_user__"]);
  });

  test("doesn't serve writes yet", async () => {
    const response = await appCall("/app/cards/createCard", { content: "x" });
    expect(response.status).toBe(501);
    expect(((await response.json()) as { code: string }).code).toBe(
      "NOT_SERVED"
    );
  });

  test("needs a session, and a shadow read the shadowed account's", async () => {
    const signedOut = await app.request(
      "/app/cards/getCards",
      { method: "POST", body: "{}" },
      env()
    );
    expect(signedOut.status).toBe(401);
    const otherAccount = await appCall(
      "/app/cards/getCards",
      {},
      {
        extra: { SHADOW_CALLER: "teak_someone_else" },
      }
    );
    expect(otherAccount.status).toBe(401);
  });
});

describe("GET /v1/<read>", () => {
  test("answers the shadow caller as the public API does", async () => {
    const response = await app.request(
      "/v1/cards?limit=1",
      {},
      env({ SHADOW_CALLER: TEAK_USER })
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      items: { id: string; tags: string[] }[];
      pageInfo: { hasMore: boolean };
    };
    expect(body.items.map((item) => [item.id, item.tags])).toEqual([
      [newerCard._id, ["reading"]],
    ]);
    expect(body.pageInfo.hasMore).toBe(true);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
  });

  test("doesn't serve /v1 writes yet", async () => {
    const response = await app.request(
      "/v1/cards",
      { method: "POST", body: "{}" },
      env({ SHADOW_CALLER: TEAK_USER })
    );
    expect(response.status).toBe(501);
  });
});
