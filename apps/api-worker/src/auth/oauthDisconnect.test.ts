import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { createApp } from "../app";
import type { Env } from "../env";
import * as globalSchema from "../global/schema";
import { registerAccount } from "../router/accounts";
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
import { documents } from "../test/writeCalls";
import * as vault from "../vault/schema";
import { serveWrite, type WriteCall } from "../writes/serve";

// `POST /v1/oauth/disconnect` on teak-api: a Connect grant disconnects
// itself with its own token, as Convex's `workos/connectRevocation.ts` does.

const authKit = await fakeAuthKit();
const issuer = fakeConnectIssuer();
const app = createApp({ keySet: () => authKit.keySet });
const APP = "connect_app_cli";
let world: Scenario;
let workos: string[];

beforeEach(async () => {
  world = await scenario();
  await world.put("users", [userDoc()]);
  await registerAccount(world.d1, {
    backend: "cloudflare",
    teakUserId: TEAK_USER,
    workosUserId: USER_ID,
  });
  workos = [];
  // WorkOS's Management API: the user authorized the CLI's app.
  issuer.install((input, init) => {
    const request = new Request(input, init);
    workos.push(`${request.method} ${new URL(request.url).pathname}`);
    return Promise.resolve(
      request.method === "DELETE"
        ? new Response(null, { status: 204 })
        : Response.json({
            data: [{ application: { client_id: CONNECT_CLIENT, id: APP } }],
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
    // The edge stops answering the user's MCP sessions as theirs.
    expect(
      (await documents(world, vault.workflowDispatches)).map((d) => d.kind)
    ).toContain("purgeEdgeIdentity");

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

  test("leaves an account Convex serves to Convex", async () => {
    await world.d1
      .prepare("UPDATE accounts SET backend = 'convex' WHERE teak_user_id = ?")
      .bind(TEAK_USER)
      .run();
    expect((await disconnect(await issuer.sign())).status).toBe(503);
    expect(workos).toEqual([]);
    expect(await consent()).toBeUndefined();
  });
});
