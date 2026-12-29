import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { createApp } from "../app";
import type { Env } from "../env";
import * as globalSchema from "../global/schema";
import { authKit, CLIENT_ID, USER_ID } from "../test/authKit";
import {
  CONNECT_CLIENT,
  CONNECT_ISSUER,
  CONSENT_ID,
  fakeConnectIssuer,
  MCP_RESOURCE,
} from "../test/connectTokens";
import { fakeVault } from "../test/fakeVault";
import { selectRows, testGlobal } from "../test/storage";
import {
  doc,
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../test/vaultScenario";
import { eq } from "../vault/sqlExpr";

// WorkOS Connect tokens on `/v1`, checked by the backend itself
// (src/auth/connect.ts) as `publicApi/http/auth.ts` checks them: the
// issuer's signature for the API resource, then the consent and its owner.

const issuer = fakeConnectIssuer();
const app = createApp({ keySet: () => authKit.keySet });
let world: Scenario;

beforeAll(() => {
  issuer.install();
});
afterAll(() => {
  issuer.restore();
});

beforeEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      world = yield* scenario();
      yield* world.put("users", [userDoc()]);
    })
  )
);

const env = (extra: Partial<Env> = {}) =>
  ({
    WORKOS_CLIENT_ID: CLIENT_ID,
    GLOBAL_DB: world.d1,
    WORKOS_AUTHKIT_DOMAIN: CONNECT_ISSUER,
    USER_VAULT: {
      getByName: () => fakeVault(world),
    },
    ...extra,
  }) as unknown as Env;

const getMe = Effect.fnUntraced(function* (
  token: string,
  extra: Partial<Env> = {}
) {
  const response = yield* Effect.promise(() =>
    app.fetch(
      new Request("https://teak-api.test/v1/me", {
        headers: { Authorization: `Bearer ${token}` },
      }),
      env(extra)
    )
  );
  return {
    status: response.status,
    body: (yield* Effect.promise(() => response.json())) as any,
  };
});

const consents = () =>
  selectRows(
    testGlobal(world.d1),
    globalSchema.workosConsents,
    eq(globalSchema.workosConsents.consentId, CONSENT_ID)
  );

describe("a Connect token on /v1", () => {
  const refused = {
    status: 401,
    body: { code: "UNAUTHORIZED", error: "Invalid or expired access token" },
  };

  it.live("is accepted for its owner, and its consent recorded", () =>
    Effect.gen(function* () {
      const answer = yield* getMe(yield* issuer.sign());
      expect(answer.status).toBe(200);
      expect(answer.body.data.id).toBe(TEAK_USER);
      const [consent] = yield* consents();
      expect(consent).toMatchObject({
        clientId: CONNECT_CLIENT,
        userId: TEAK_USER,
        workosUserId: USER_ID,
      });
      expect(consent?.firstSeenAt).toBe(consent?.lastSeenAt as number);
    })
  );

  it.live("reads its owner and consent in one trip to the database", () =>
    Effect.gen(function* () {
      const token = yield* issuer.sign();
      expect((yield* getMe(token)).status).toBe(200);
      const { d1 } = world;
      let open = 0;
      let mostOpen = 0;
      const prepare = (sql: string) => {
        const statement = d1.prepare(sql);
        return {
          bind: (...values: unknown[]) => {
            const bound = statement.bind(...values);
            const read = <T>(rows: () => Promise<T>) =>
              Effect.runPromise(
                Effect.gen(function* () {
                  open += 1;
                  mostOpen = Math.max(mostOpen, open);
                  yield* Effect.sleep("20 millis");
                  const found = yield* Effect.promise(rows);
                  open -= 1;
                  return found;
                })
              );
            return {
              all: () => read(() => bound.all()),
              raw: () => read(() => bound.raw()),
              run: () => read(() => bound.run()),
            };
          },
        };
      };
      const answer = yield* getMe(token, {
        GLOBAL_DB: { ...d1, prepare } as unknown as D1Database,
      });
      expect(answer.status).toBe(200);
      expect(mostOpen).toBe(2);
    })
  );

  it.live("still refuses the owner when the consent can't be read", () =>
    Effect.gen(function* () {
      const { d1 } = world;
      const prepare = (sql: string) =>
        d1.prepare(sql.replace("workos_consents", "no_such_table"));
      const answer = yield* getMe(
        yield* issuer.sign({ sub: "user_01NOBODY" }),
        {
          GLOBAL_DB: { ...d1, prepare } as unknown as D1Database,
        }
      );
      expect(answer).toEqual(refused);
    })
  );

  it.live("touches a consent last seen over five minutes ago", () =>
    Effect.gen(function* () {
      const seen = Date.now() - 10 * 60 * 1000;
      yield* world.put("workosConsents", [
        doc("workosConsents", {
          consentId: CONSENT_ID,
          userId: TEAK_USER,
          workosUserId: USER_ID,
          clientId: CONNECT_CLIENT,
          firstSeenAt: seen,
          lastSeenAt: seen,
        }),
      ]);
      expect((yield* getMe(yield* issuer.sign())).status).toBe(200);
      const [consent] = yield* consents();
      expect(consent?.firstSeenAt).toBe(seen);
      expect(consent?.lastSeenAt).toBeGreaterThan(seen);
    })
  );

  it.live("is refused once its consent is revoked", () =>
    Effect.gen(function* () {
      yield* world.put("workosConsents", [
        doc("workosConsents", {
          consentId: CONSENT_ID,
          userId: TEAK_USER,
          workosUserId: USER_ID,
          clientId: CONNECT_CLIENT,
          firstSeenAt: 1,
          lastSeenAt: 1,
          revokedAt: 2,
        }),
      ]);
      expect(yield* getMe(yield* issuer.sign())).toEqual(refused);
    })
  );

  it.live("is refused when the consent names another client", () =>
    Effect.gen(function* () {
      yield* world.put("workosConsents", [
        doc("workosConsents", {
          consentId: CONSENT_ID,
          userId: TEAK_USER,
          workosUserId: USER_ID,
          clientId: "client_01SOMEONEELSE",
          firstSeenAt: 1,
          lastSeenAt: 1,
        }),
      ]);
      expect(yield* getMe(yield* issuer.sign())).toEqual(refused);
    })
  );

  it.live(
    "is refused for the MCP resource, expired, or for an unknown user",
    () =>
      Effect.gen(function* () {
        const now = Math.floor(Date.now() / 1000);
        for (const token of [
          yield* issuer.sign({ aud: MCP_RESOURCE }),
          yield* issuer.sign({ iat: now - 600, exp: now - 60 }),
          yield* issuer.sign({ sub: "user_01NOBODY" }),
          yield* issuer.sign({ scope: "openid" }),
        ]) {
          expect(yield* getMe(token)).toEqual(refused);
        }
        expect(yield* consents()).toEqual([]);
      })
  );

  it.live("is refused while the owner's address is unverified", () =>
    Effect.gen(function* () {
      world = yield* scenario();
      yield* world.put("users", [userDoc({ emailVerified: false })]);
      expect(yield* getMe(yield* issuer.sign())).toEqual(refused);
    })
  );

  it.live("answers 500 where no Connect issuer is configured", () =>
    Effect.gen(function* () {
      expect(
        yield* getMe(yield* issuer.sign(), {
          WORKOS_AUTHKIT_DOMAIN: undefined,
        })
      ).toEqual({
        status: 500,
        body: { code: "INTERNAL_ERROR", error: "Failed to authorize request" },
      });
    })
  );
});
