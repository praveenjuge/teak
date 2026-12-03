import { beforeAll, describe, expect, test } from "bun:test";
import { createApp } from "../app";
import type { Env } from "../env";
import { asShadowRead } from "../shadow/caller";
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
  { token, shadowFor }: { shadowFor?: string; token?: string } = {}
) => {
  const request = new Request(`https://teak-api.test${path}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token ?? (await authKit.sign())}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  return await app.fetch(
    shadowFor ? asShadowRead(request, shadowFor) : request,
    env()
  );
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

  test("answers with the app API's one set of CORS methods", async () => {
    const response = await appCall("/app/cards/getCards", {});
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

  test("doesn't serve writes yet", async () => {
    const response = await appCall("/app/cards/createCard", { content: "x" });
    expect(response.status).toBe(501);
    expect(((await response.json()) as { code: string }).code).toBe(
      "NOT_SERVED"
    );
  });

  test("reads as no one signed out, as Convex does; a shadow read only as its account", async () => {
    for (const headers of [{}, { Authorization: "Bearer not-a-token" }]) {
      const signedOut = await app.request(
        "/app/cards/getCards",
        { method: "POST", body: "{}", headers },
        env()
      );
      expect(signedOut.status).toBe(200);
      expect(await signedOut.json()).toEqual([]);
    }
    const unverified = await app.fetch(
      asShadowRead(
        new Request("https://teak-api.test/app/cards/getCards", {
          method: "POST",
          body: "{}",
          headers: { Authorization: "Bearer not-a-token" },
        }),
        TEAK_USER
      ),
      env()
    );
    expect(unverified.status).toBe(401);
    const otherAccount = await appCall(
      "/app/cards/getCards",
      {},
      { shadowFor: "teak_someone_else" }
    );
    expect(otherAccount.status).toBe(401);
  });
});

describe("GET /v1/<read>", () => {
  test("answers only the shadow caller until it takes API credentials", async () => {
    const response = await app.request("/v1/cards", {}, env());
    expect(response.status).toBe(401);
  });

  test("never takes the shadow caller from the environment", async () => {
    const response = await app.request("/v1/cards", {}, {
      ...env(),
      SHADOW_CALLER: TEAK_USER,
    } as unknown as Env);
    expect(response.status).toBe(401);
  });

  test("doesn't serve /v1 writes yet", async () => {
    const response = await app.fetch(
      asShadowRead(
        new Request("https://teak-api.test/v1/cards", {
          method: "POST",
          body: "{}",
        }),
        TEAK_USER
      ),
      env()
    );
    expect(response.status).toBe(501);
  });
});
