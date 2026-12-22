import { beforeEach, describe, expect, it } from "@teak/effect-test";
import { Effect } from "effect";
import { createApp } from "../app";
import type { Env } from "../env";
import { insertKey } from "../global/apiKeys";
import * as globalSchema from "../global/schema";
import type { ReadCall } from "../reads/serve";
import { serveRead } from "../reads/serve";
import { CLIENT_ID, fakeAuthKit } from "../test/authKit";
import { selectRows, testGlobal, updateRows } from "../test/storage";
import {
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../test/vaultScenario";
import { documents } from "../test/writeCalls";
import * as vault from "../vault/schema";
import { eq } from "../vault/sqlExpr";
import { serveWrite, type WriteCall } from "./serve";

const authKit = await Effect.runPromise(fakeAuthKit());
let world: Scenario;
const vaults: string[] = [];

beforeEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      world = yield* scenario();
      yield* world.put("users", [userDoc()]);
      vaults.length = 0;
    })
  )
);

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

const appWrite = Effect.fnUntraced(function* (
  path: string,
  body: unknown,
  extra: Partial<Env> = {}
) {
  return yield* Effect.flatMap(
    Effect.promise(() => authKit.sign()),
    (token) =>
      Effect.promise(() =>
        app.fetch(
          new Request(`https://teak-api.test${path}`, {
            method: "POST",
            headers: { Authorization: `Bearer ${token}` },
            body: JSON.stringify(body),
          }),
          env(extra)
        )
      )
  );
});

describe("POST /app/<mutation>", () => {
  it.live("runs a card write in the session's vault", () =>
    Effect.gen(function* () {
      const response = yield* appWrite("/app/cards/createCard", {
        content: "Saved through the route",
      });
      expect(response.status).toBe(200);
      expect(vaults).toEqual([TEAK_USER]);
      expect(documents(world, vault.cards).map((card) => card.content)).toEqual(
        ["Saved through the route"]
      );
    })
  );
});

describe("/v1 writes", () => {
  it.live("takes an API key D1 holds", () =>
    Effect.gen(function* () {
      const { key } = yield* insertKey(testGlobal(world.d1), {
        name: "Default API key",
        now: Date.now(),
        ownerId: TEAK_USER,
        scopes: ["full_access"],
      });
      const created = yield* Effect.promise(() =>
        app.request(
          "/v1/cards",
          {
            method: "POST",
            headers: { Authorization: `Bearer ${key}` },
            body: JSON.stringify({ content: "From a key" }),
          },
          env()
        )
      );
      expect(created.status).toBe(200);
      const db = testGlobal(world.d1);
      const [row] = yield* selectRows(db, globalSchema.apiKeys);
      expect(row?.lastUsedAt).toBeNumber();
      yield* updateRows(
        db,
        globalSchema.apiKeys,
        { status: "revoked" },
        eq(globalSchema.apiKeys.id, row?.id ?? "")
      );
      const refused = yield* Effect.promise(() =>
        app.request(
          "/v1/cards",
          { headers: { Authorization: `Bearer ${key}` } },
          env()
        )
      );
      expect(refused.status).toBe(401);
      expect(yield* Effect.promise(() => refused.json())).toEqual({
        code: "INVALID_API_KEY",
        error: "Invalid or revoked API key",
      });
    })
  );

  it.live("refuses a missing or malformed credential", () =>
    Effect.gen(function* () {
      const missing = yield* Effect.promise(() =>
        app.request("/v1/cards", {}, env())
      );
      expect(missing.status).toBe(401);
      expect(
        ((yield* Effect.promise(() => missing.json())) as { code: string }).code
      ).toBe("UNAUTHORIZED");
      const malformed = yield* Effect.promise(() =>
        app.request(
          "/v1/cards",
          { headers: { Authorization: "Bearer not-a-key" } },
          env()
        )
      );
      expect(
        ((yield* Effect.promise(() => malformed.json())) as { code: string })
          .code
      ).toBe("INVALID_API_KEY");
    })
  );

  it.live("refuses a key D1 doesn't hold", () =>
    Effect.gen(function* () {
      const refused = yield* Effect.promise(() =>
        app.request(
          "/v1/cards",
          {
            headers: {
              Authorization: `Bearer teakapi_secret_live_deadbeef_${"1".repeat(64)}`,
            },
          },
          env()
        )
      );
      expect(refused.status).toBe(401);
      expect(yield* Effect.promise(() => refused.json())).toEqual({
        code: "INVALID_API_KEY",
        error: "Invalid or revoked API key",
      });
    })
  );
});

describe("/v1 with a Teak app's session", () => {
  const keyFor = Effect.fnUntraced(function* () {
    return (yield* insertKey(testGlobal(world.d1), {
      name: "Default API key",
      now: Date.now(),
      ownerId: TEAK_USER,
      scopes: ["full_access"],
    })).key;
  });

  it.live("saves a card in the session's vault", () =>
    Effect.gen(function* () {
      const created = yield* Effect.flatMap(
        Effect.promise(() => authKit.sign()),
        (token) =>
          Effect.promise(() =>
            app.request(
              "/v1/cards",
              {
                method: "POST",
                headers: {
                  Authorization: `Bearer ${token}`,
                  "Teak-Client": "android",
                },
                body: JSON.stringify({ content: "From the Android app" }),
              },
              env()
            )
          )
      );
      expect(created.status).toBe(200);
      expect(vaults).toEqual([TEAK_USER]);
      expect(documents(world, vault.cards)).toMatchObject([
        { content: "From the Android app" },
      ]);
    })
  );

  it.live("account operations take a session and refuse an API key", () =>
    Effect.gen(function* () {
      const bySession = yield* Effect.flatMap(
        Effect.promise(() => authKit.sign()),
        (token) =>
          Effect.promise(() =>
            app.request(
              "/v1/api-keys",
              {
                method: "POST",
                headers: { Authorization: `Bearer ${token}` },
                body: JSON.stringify({ name: "Script" }),
              },
              env()
            )
          )
      );
      expect(bySession.status).toBe(201);
      const byKey = yield* Effect.flatMap(keyFor(), (key) =>
        Effect.promise(() =>
          app.request(
            "/v1/api-keys",
            { headers: { Authorization: `Bearer ${key}` } },
            env()
          )
        )
      );
      expect(byKey.status).toBe(403);
      expect(
        ((yield* Effect.promise(() => byKey.json())) as { code: string }).code
      ).toBe("SESSION_REQUIRED");
    })
  );

  it.live("the sign-in settings need no sign-in", () =>
    Effect.gen(function* () {
      const config = yield* Effect.promise(() =>
        app.request("/v1/auth/config", {}, env())
      );
      expect(config.status).toBe(200);
      expect(yield* Effect.promise(() => config.json())).toMatchObject({
        primary: "workos",
        minimumAppVersions: {
          android: expect.any(String),
          apple: expect.any(String),
        },
      });
    })
  );

  it.live("bootstrap answers for a session that already has an account", () =>
    Effect.gen(function* () {
      const answer = yield* Effect.flatMap(
        Effect.promise(() => authKit.sign({ email: "reader@example.com" })),
        (token) =>
          Effect.promise(() =>
            app.request(
              "/v1/me/bootstrap",
              {
                method: "POST",
                headers: {
                  Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({ platform: "android" }),
              },
              env()
            )
          )
      );
      expect(answer.status).toBe(200);
      expect(yield* Effect.promise(() => answer.json())).toEqual({
        status: "ok",
        teakUserId: TEAK_USER,
      });
    })
  );
});
