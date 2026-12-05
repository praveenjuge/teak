import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { createApp } from "../app";
import type { Env } from "../env";
import * as globalSchema from "../global/schema";
import { type ReadCall, serveRead } from "../reads/serve";
import { registerAccount } from "../router/accounts";
import { CLIENT_ID, fakeAuthKit, USER_ID } from "../test/authKit";
import {
  CONNECT_CLIENT,
  CONNECT_ISSUER,
  CONSENT_ID,
  fakeConnectIssuer,
  MCP_RESOURCE,
} from "../test/connectTokens";
import {
  doc,
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../test/vaultScenario";
import { serveWrite, type WriteCall } from "../writes/serve";
import { clearV1Callers } from "./v1Caller";

// WorkOS Connect tokens on `/v1`, checked by teak-api itself
// (src/auth/connect.ts) as `publicApi/http/auth.ts` checks them: the
// issuer's signature for the API resource, then the consent and its owner.

const authKit = await fakeAuthKit();
const issuer = fakeConnectIssuer();
const app = createApp({ keySet: () => authKit.keySet });
let world: Scenario;

beforeAll(() => {
  issuer.install();
});
afterAll(() => {
  issuer.restore();
});

beforeEach(async () => {
  world = await scenario();
  await world.put("users", [userDoc()]);
  clearV1Callers();
});

const env = (extra: Partial<Env> = {}) =>
  ({
    WORKOS_CLIENT_ID: CLIENT_ID,
    GLOBAL_DB: world.d1,
    WORKOS_AUTHKIT_DOMAIN: CONNECT_ISSUER,
    TEAK_API_SERVES_WRITES: "true",
    USER_VAULT: {
      getByName: () => ({
        serveRead: (call: ReadCall) => serveRead(world.stores, world.env, call),
        serveWrite: (call: WriteCall) =>
          serveWrite(world.writeStores, world.env, call),
        // The caller's own API limit (src/auth/rateLimits.ts), never hit here.
        chargeApiRequest: () => Promise.resolve({ ok: true }),
      }),
    },
    ...extra,
  }) as unknown as Env;

const getMe = async (token: string, extra: Partial<Env> = {}) => {
  const response = await app.fetch(
    new Request("https://teak-api.test/v1/me", {
      headers: { Authorization: `Bearer ${token}` },
    }),
    env(extra)
  );
  return { status: response.status, body: (await response.json()) as any };
};

const consents = () =>
  drizzle(world.d1, { schema: globalSchema })
    .select()
    .from(globalSchema.workosConsents)
    .where(eq(globalSchema.workosConsents.consentId, CONSENT_ID));

describe("a Connect token on /v1", () => {
  test("is accepted for its owner, and its consent recorded", async () => {
    const answer = await getMe(await issuer.sign());
    expect(answer.status).toBe(200);
    expect(answer.body.data.id).toBe(TEAK_USER);
    const [consent] = await consents();
    expect(consent).toMatchObject({
      clientId: CONNECT_CLIENT,
      userId: TEAK_USER,
      workosUserId: USER_ID,
    });
    expect(consent?.firstSeenAt).toBe(consent?.lastSeenAt as number);
  });

  test("records nothing where teak-api takes no writes", async () => {
    const answer = await getMe(await issuer.sign(), {
      TEAK_API_SERVES_WRITES: undefined,
    });
    expect(answer.status).toBe(200);
    expect(await consents()).toEqual([]);
  });

  test("records it for an account on teak-api, with the all-writes switch off", async () => {
    await registerAccount(world.d1, {
      backend: "cloudflare",
      teakUserId: TEAK_USER,
      workosUserId: USER_ID,
    });
    const answer = await getMe(await issuer.sign(), {
      TEAK_API_SERVES_WRITES: undefined,
    });
    expect(answer.status).toBe(200);
    expect(await consents()).toHaveLength(1);
  });

  test("touches a consent last seen over five minutes ago", async () => {
    const seen = Date.now() - 10 * 60 * 1000;
    await world.put("workosConsents", [
      doc("workosConsents", {
        consentId: CONSENT_ID,
        userId: TEAK_USER,
        workosUserId: USER_ID,
        clientId: CONNECT_CLIENT,
        firstSeenAt: seen,
        lastSeenAt: seen,
      }),
    ]);
    expect((await getMe(await issuer.sign())).status).toBe(200);
    const [consent] = await consents();
    expect(consent?.firstSeenAt).toBe(seen);
    expect(consent?.lastSeenAt).toBeGreaterThan(seen);
  });

  const refused = {
    status: 401,
    body: { code: "UNAUTHORIZED", error: "Invalid or expired access token" },
  };

  test("is refused once its consent is revoked", async () => {
    await world.put("workosConsents", [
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
    expect(await getMe(await issuer.sign())).toEqual(refused);
  });

  test("is refused when the consent names another client", async () => {
    await world.put("workosConsents", [
      doc("workosConsents", {
        consentId: CONSENT_ID,
        userId: TEAK_USER,
        workosUserId: USER_ID,
        clientId: "client_01SOMEONEELSE",
        firstSeenAt: 1,
        lastSeenAt: 1,
      }),
    ]);
    expect(await getMe(await issuer.sign())).toEqual(refused);
  });

  test("is refused for the MCP resource, expired, or for an unknown user", async () => {
    const now = Math.floor(Date.now() / 1000);
    for (const token of [
      await issuer.sign({ aud: MCP_RESOURCE }),
      await issuer.sign({ iat: now - 600, exp: now - 60 }),
      await issuer.sign({ sub: "user_01NOBODY" }),
      await issuer.sign({ scope: "openid" }),
    ]) {
      expect(await getMe(token)).toEqual(refused);
    }
    expect(await consents()).toEqual([]);
  });

  test("is refused while the owner's address is unverified", async () => {
    world = await scenario();
    await world.put("users", [userDoc({ emailVerified: false })]);
    expect(await getMe(await issuer.sign())).toEqual(refused);
  });

  test("answers 500 where no Connect issuer is configured", async () => {
    expect(
      await getMe(await issuer.sign(), { WORKOS_AUTHKIT_DOMAIN: undefined })
    ).toEqual({
      status: 500,
      body: { code: "INTERNAL_ERROR", error: "Failed to authorize request" },
    });
  });
});
