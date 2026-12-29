import {
  beforeEach,
  describe,
  expect,
  it,
} from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { Env } from "../env";
import { insertKey } from "../global/apiKeys";
import { authKit, fakeAuthKit } from "../test/authKit";
import { slowD1 } from "../test/slowD1";
import { testGlobal } from "../test/storage";
import {
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../test/vaultScenario";
import { authorizedCaller, changeSourceFor } from "./v1Caller";

// A Teak app's AuthKit session on `/v1`: who it acts as, which app gets the
// cards it saves, and what it is refused.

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
        const caller = yield* authorize(yield* authKit.sign(), {
          "Teak-Client": "android",
        });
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
        expect(yield* authorize(yield* authKit.sign(), headers)).toMatchObject({
          cardSource: "web",
        });
      }
    })
  );

  it.live("refuses a session whose account it can't use, saying why", () =>
    Effect.gen(function* () {
      yield* world.put("users", [userDoc({ emailVerified: false })]);
      expect(yield* authorize(yield* authKit.sign())).toEqual({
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
      expect(yield* authorize(yield* authKit.sign())).toMatchObject({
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
        yield* authKit.sign({}, { expiresIn: -1 }),
        yield* other.sign(),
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
      const caller = yield* authorize(yield* authKit.sign(), {}, "mcp");
      expect("teakUserId" in caller).toBe(false);
    })
  );
});

describe("authorizeV1 with an API key", () => {
  const OTHER_USER = "teak_other";
  const refused = {
    status: 401,
    body: { code: "INVALID_API_KEY", error: "Invalid or revoked API key" },
    headers: {},
  };
  const newKey = (ownerId = TEAK_USER, scopes = ["full_access"]) =>
    insertKey(testGlobal(world.d1), {
      name: "Key",
      now: Date.now(),
      ownerId,
      scopes,
    });
  const authorizeOn = (d1: D1Database, token: string) =>
    authorizedCaller({ ...env(), GLOBAL_DB: d1 } as Env, request(token), "api");

  it.live("reads the key and its owner in one trip to the database", () =>
    Effect.gen(function* () {
      yield* world.put("users", [userDoc()]);
      const { key, keyId } = yield* newKey();
      const { d1, seen } = slowD1(world.d1);
      expect(yield* authorizeOn(d1, key)).toMatchObject({
        cardSource: "api",
        rateLimitKey: `component:${keyId}`,
        teakUserId: TEAK_USER,
      });
      expect(seen.mostOpen).toBe(2);
    })
  );

  for (const [why, owner] of [
    ["is deleted", { deletedAt: 1 }],
    ["is deleted at WorkOS", { workosDeletedAt: 1 }],
    ["is being deleted", { deletionStartedAt: 1 }],
    ["has no verified address", { emailVerified: false }],
  ] as const) {
    it.live(`refuses a key whose owner ${why}`, () =>
      Effect.gen(function* () {
        yield* world.put("users", [userDoc(owner)]);
        expect(yield* authorize((yield* newKey()).key)).toEqual(refused);
      })
    );
  }

  it.live("refuses a key with no owner, or without access", () =>
    Effect.gen(function* () {
      expect(yield* authorize((yield* newKey()).key)).toEqual(refused);
      yield* world.put("users", [userDoc()]);
      expect(yield* authorize((yield* newKey(TEAK_USER, [])).key)).toEqual(
        refused
      );
    })
  );

  it.live("judges a key by its own owner when two share a prefix", () =>
    Effect.gen(function* () {
      yield* world.put("users", [userDoc()]);
      const live = yield* newKey();
      const orphan = yield* newKey(OTHER_USER);
      yield* Effect.promise(() =>
        world.d1
          .prepare(
            "UPDATE api_keys SET lookup_prefix = ?, hash = ? WHERE id = ?"
          )
          .bind(
            live.lookupPrefix,
            new Bun.CryptoHasher("sha256")
              .update(
                orphan.key.replace(orphan.lookupPrefix, live.lookupPrefix)
              )
              .digest("hex"),
            orphan.keyId
          )
          .run()
      );
      expect(yield* authorize(live.key)).toMatchObject({
        teakUserId: TEAK_USER,
      });
      expect(
        yield* authorize(
          orphan.key.replace(orphan.lookupPrefix, live.lookupPrefix)
        )
      ).toEqual(refused);
    })
  );

  it.live("fails, not refuses, when only the owner can't be read", () =>
    Effect.gen(function* () {
      yield* world.put("users", [userDoc()]);
      const { key } = yield* newKey();
      const prepare = (sql: string) =>
        world.d1.prepare(sql.replace("FROM users", "FROM no_such_table"));
      const broken = { ...world.d1, prepare } as unknown as D1Database;
      expect((yield* Effect.exit(authorizeOn(broken, key)))._tag).toBe(
        "Failure"
      );
      const unknown = `teakapi_secret_live_deadbeef_${"1".repeat(64)}`;
      expect(yield* authorizeOn(broken, unknown)).toEqual(refused);
    })
  );
});

it("card-change analytics names every Teak app `app`", () => {
  expect(changeSourceFor("web")).toBe("app");
  expect(changeSourceFor("share_intent")).toBe("app");
  expect(changeSourceFor("cli")).toBe("cli");
});
