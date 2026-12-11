import { beforeEach, describe, expect, test } from "bun:test";
import { Effect } from "effect";
import type { Env } from "../env";
import { fakeAuthKit } from "../test/authKit";
import {
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../test/vaultScenario";
import { authorizedCaller, changeSourceFor } from "./v1Caller";

// A Teak app's AuthKit session on `/v1`: who it acts as, which app gets the
// cards it saves, and what it is refused.

const authKit = await fakeAuthKit();
let world: Scenario;

beforeEach(async () => {
  world = await scenario();
});

const env = () => ({ ...world.env, GLOBAL_DB: world.d1 }) as unknown as Env;

const request = (token: string, headers: Record<string, string> = {}) =>
  new Request("https://backend.internal/v1/me", {
    headers: { Authorization: `Bearer ${token}`, ...headers },
  });

const authorize = async (
  token: string,
  headers: Record<string, string> = {},
  resource: "api" | "mcp" = "api"
) =>
  await Effect.runPromise(
    authorizedCaller(env(), request(token, headers), resource, {
      keySet: authKit.keySet,
    })
  );

describe("authorizeV1 with a session token", () => {
  test("acts as the session's Teak account, crediting the app it names", async () => {
    await world.put("users", [userDoc()]);
    const caller = await authorize(await authKit.sign(), {
      "Teak-Client": "android",
    });
    expect(caller).toMatchObject({
      cardSource: "android",
      rateLimitKey: `session:${TEAK_USER}`,
      teakUserId: TEAK_USER,
      session: { owner: { status: "ok", teakUserId: TEAK_USER } },
    });
  });

  test("credits the web app when the call names no known app", async () => {
    await world.put("users", [userDoc()]);
    for (const headers of [{}, { "Teak-Client": "toaster" }]) {
      expect(await authorize(await authKit.sign(), headers)).toMatchObject({
        cardSource: "web",
      });
    }
  });

  test("refuses a session whose account it can't use, saying why", async () => {
    await world.put("users", [userDoc({ emailVerified: false })]);
    expect(await authorize(await authKit.sign())).toEqual({
      status: 403,
      body: {
        code: "ACCOUNT_UNAVAILABLE",
        error: "This sign-in has no Teak account it can use",
        reason: "verify_email",
      },
      headers: {},
    });
  });

  test("refuses a session with no account yet", async () => {
    expect(await authorize(await authKit.sign())).toMatchObject({
      status: 403,
      body: { reason: "missing_mapping" },
    });
  });

  test("refuses an expired or forged session token", async () => {
    await world.put("users", [userDoc()]);
    const other = await fakeAuthKit();
    for (const token of [
      await authKit.sign({}, { expiresIn: "-1s" }),
      await other.sign(),
    ]) {
      expect(await authorize(token)).toMatchObject({
        status: 401,
        body: { code: "UNAUTHORIZED" },
      });
    }
  });

  test("isn't taken on the MCP server", async () => {
    await world.put("users", [userDoc()]);
    const caller = await authorize(await authKit.sign(), {}, "mcp");
    expect("teakUserId" in caller).toBe(false);
  });
});

test("card-change analytics names every Teak app `app`", () => {
  expect(changeSourceFor("web")).toBe("app");
  expect(changeSourceFor("share_intent")).toBe("app");
  expect(changeSourceFor("cli")).toBe("cli");
});
