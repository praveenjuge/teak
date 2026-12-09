import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { createApp } from "../app";
import type { Env } from "../env";
import * as globalSchema from "../global/schema";
import { fakeAuthKit, USER_ID } from "../test/authKit";
import {
  CONNECT_CLIENT,
  CONNECT_ISSUER,
  CONSENT_ID,
  fakeConnectIssuer,
} from "../test/connectTokens";
import {
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../test/vaultScenario";
import { serveWrite, type WriteCall } from "../writes/serve";

// `POST /v1/oauth/disconnect` in the backend: a Connect grant disconnects
// itself with its own token.

const authKit = await fakeAuthKit();
const issuer = fakeConnectIssuer();
const app = createApp({ keySet: () => authKit.keySet });
const APP = "connect_app_cli";
let world: Scenario;
let workos: string[];

beforeEach(async () => {
  world = await scenario();
  await world.put("users", [userDoc()]);
  workos = [];
  // WorkOS's Management API: the user authorized the CLI's app.
  issuer.install((input, init) => {
    const request = new Request(input, init);
    workos.push(`${request.method} ${new URL(request.url).pathname}`);
    return Promise.resolve(
      request.method === "DELETE"
        ? new Response(null, { status: 204 })
        : Response.json({
            data: [
              {
                object: "authorized_connect_application",
                id: "authorized_connect_app_01",
                granted_scopes: [],
                application: {
                  object: "connect_application",
                  application_type: "oauth",
                  client_id: CONNECT_CLIENT,
                  id: APP,
                  name: "Teak CLI",
                  description: null,
                  scopes: [],
                  redirect_uris: [],
                  uses_pkce: true,
                  is_first_party: true,
                  created_at: "2026-12-01T00:00:00.000Z",
                  updated_at: "2026-12-01T00:00:00.000Z",
                },
              },
            ],
            list_metadata: {},
          })
    );
  });
});

afterEach(() => {
  issuer.restore();
});

const env = () =>
  ({
    GLOBAL_DB: world.d1,
    WORKOS_AUTHKIT_DOMAIN: CONNECT_ISSUER,
    USER_VAULT: {
      getByName: () => ({
        serveWrite: (call: WriteCall) =>
          serveWrite(
            world.writeStores,
            { ...world.env, WORKOS_API_KEY: "sk_test_workos" },
            call
          ),
      }),
    },
  }) as unknown as Env;

const disconnect = async (token: string) =>
  await app.fetch(
    new Request("https://teak-api.test/v1/oauth/disconnect", {
      headers: { Authorization: `Bearer ${token}` },
      method: "POST",
    }),
    env()
  );

const consent = async () => {
  const [row] = await drizzle(world.d1, { schema: globalSchema })
    .select()
    .from(globalSchema.workosConsents)
    .where(eq(globalSchema.workosConsents.consentId, CONSENT_ID));
  return row;
};

describe("POST /v1/oauth/disconnect", () => {
  test("an expired token disconnects its own grant", async () => {
    const past = Math.floor(Date.now() / 1000) - 3600;
    const response = await disconnect(
      await issuer.sign({ exp: past, iat: past - 300 })
    );
    expect(response.status).toBe(204);
    expect(workos).toContain(
      `DELETE /user_management/users/${USER_ID}/authorized_applications/${APP}`
    );
    expect(await consent()).toMatchObject({
      clientId: CONNECT_CLIENT,
      userId: TEAK_USER,
    });
    expect((await consent())?.revokedAt).toBeNumber();

    // A second disconnect finds it done.
    workos.length = 0;
    expect((await disconnect(await issuer.sign())).status).toBe(204);
    expect(workos).toEqual([]);
  });

  test("refuses a token that isn't the issuer's", async () => {
    const response = await disconnect("not-a-token");
    expect(response.status).toBe(401);
    expect(workos).toEqual([]);
  });
});
