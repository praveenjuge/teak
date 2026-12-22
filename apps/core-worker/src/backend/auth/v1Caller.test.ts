import { beforeEach, describe, expect, it } from "@teak/effect-test";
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

const authKit = await Effect.runPromise(fakeAuthKit());
let world: Scenario;

beforeEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      world = yield* scenario();
    })
  )
);

const env = () => ({ ...world.env, GLOBAL_DB: world.d1 }) as unknown as Env;

const request = (token: string, headers: Record<string, string> = {}) =>
  new Request("https://backend.internal/v1/me", {
    headers: { Authorization: `Bearer ${token}`, ...headers },
  });

const authorize = (
  token: string,
  headers: Record<string, string> = {},
  resource: "api" | "mcp" = "api"
) =>
  authorizedCaller(env(), request(token, headers), resource, {
    keySet: authKit.keySet,
  });

describe("authorizeV1 with a session token", () => {
  it.live(
    "acts as the session's Teak account, crediting the app it names",
    () =>
      Effect.gen(function* () {
        yield* world.put("users", [userDoc()]);
        const caller = yield* authorize(
          yield* Effect.promise(() => authKit.sign()),
          {
            "Teak-Client": "android",
          }
        );
        expect(caller).toMatchObject({
          cardSource: "android",
          rateLimitKey: `session:${TEAK_USER}`,
          teakUserId: TEAK_USER,
          session: { owner: { status: "ok", teakUserId: TEAK_USER } },
        });
      })
  );

  it.live("credits the web app when the call names no known app", () =>
    Effect.gen(function* () {
      yield* world.put("users", [userDoc()]);
      for (const headers of [{}, { "Teak-Client": "toaster" }]) {
        expect(
          yield* authorize(yield* Effect.promise(() => authKit.sign()), headers)
        ).toMatchObject({
          cardSource: "web",
        });
      }
    })
  );

  it.live("refuses a session whose account it can't use, saying why", () =>
    Effect.gen(function* () {
      yield* world.put("users", [userDoc({ emailVerified: false })]);
      expect(
        yield* authorize(yield* Effect.promise(() => authKit.sign()))
      ).toEqual({
        status: 403,
        body: {
          code: "ACCOUNT_UNAVAILABLE",
          error: "This sign-in has no Teak account it can use",
          reason: "verify_email",
        },
        headers: {},
      });
    })
  );

  it.live("refuses a session with no account yet", () =>
    Effect.gen(function* () {
      expect(
        yield* authorize(yield* Effect.promise(() => authKit.sign()))
      ).toMatchObject({
        status: 403,
        body: { reason: "missing_mapping" },
      });
    })
  );

  it.live("refuses an expired or forged session token", () =>
    Effect.gen(function* () {
      yield* world.put("users", [userDoc()]);
      const other = yield* fakeAuthKit();
      for (const token of [
        yield* Effect.promise(() => authKit.sign({}, { expiresIn: -1 })),
        yield* Effect.promise(() => other.sign()),
      ]) {
        expect(yield* authorize(token)).toMatchObject({
          status: 401,
          body: { code: "UNAUTHORIZED" },
        });
      }
    })
  );

  it.live("isn't taken on the MCP server", () =>
    Effect.gen(function* () {
      yield* world.put("users", [userDoc()]);
      const caller = yield* authorize(
        yield* Effect.promise(() => authKit.sign()),
        {},
        "mcp"
      );
      expect("teakUserId" in caller).toBe(false);
    })
  );
});

it("card-change analytics names every Teak app `app`", () => {
  expect(changeSourceFor("web")).toBe("app");
  expect(changeSourceFor("share_intent")).toBe("app");
  expect(changeSourceFor("cli")).toBe("cli");
});
