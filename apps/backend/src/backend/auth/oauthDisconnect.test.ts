import { spyOn } from "bun:test";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { createApp } from "../app";
import type { Env } from "../env";
import * as globalSchema from "../global/schema";
import { authKit, USER_ID } from "../test/authKit";
import {
  CONNECT_CLIENT,
  CONNECT_ISSUER,
  CONSENT_ID,
  fakeConnectIssuer,
} from "../test/connectTokens";
import { selectRows, testGlobal } from "../test/storage";
import {
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../test/vaultScenario";
import { eq } from "../vault/sqlExpr";
import { serveWrite, type WriteCall } from "../writes/serve";

// `POST /v1/oauth/disconnect` in the backend: a Connect grant disconnects
// itself with its own token.

const issuer = fakeConnectIssuer();
const app = createApp({ keySet: () => authKit.keySet });
const APP = "connect_app_cli";
let world: Scenario;
let workos: string[];

beforeEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      world = yield* scenario();
      yield* world.put("users", [userDoc()]);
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
    })
  )
);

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

const disconnect = (token: string) =>
  Effect.promise(() =>
    app.fetch(
      new Request("https://teak-api.test/v1/oauth/disconnect", {
        headers: { Authorization: `Bearer ${token}` },
        method: "POST",
      }),
      env()
    )
  );

const consent = Effect.fnUntraced(function* () {
  const [row] = yield* selectRows(
    testGlobal(world.d1),
    globalSchema.workosConsents,
    eq(globalSchema.workosConsents.consentId, CONSENT_ID)
  );
  return row;
});

describe("POST /v1/oauth/disconnect", () => {
  it.live("an expired token disconnects its own grant", () =>
    Effect.gen(function* () {
      const past = Math.floor(Date.now() / 1000) - 3600;
      const response = yield* disconnect(
        yield* issuer.sign({ exp: past, iat: past - 300 })
      );
      expect(response.status).toBe(204);
      expect(workos).toContain(
        `DELETE /user_management/users/${USER_ID}/authorized_applications/${APP}`
      );
      expect(yield* consent()).toMatchObject({
        clientId: CONNECT_CLIENT,
        userId: TEAK_USER,
      });
      expect((yield* consent())?.revokedAt).toBeNumber();

      workos.length = 0;
      expect((yield* disconnect(yield* issuer.sign())).status).toBe(204);
      expect(workos).toEqual([]);
    })
  );

  it.live("an expired token still disconnects as the seconds tick over", () =>
    Effect.gen(function* () {
      const past = Math.floor(Date.now() / 1000) - 3600;
      const token = yield* issuer.sign({ exp: past, iat: past - 300 });
      // Every look at the clock finds it a second later.
      let time = Date.now();
      const clock = spyOn(Date, "now").mockImplementation(() => {
        time += 1000;
        return time;
      });
      const response = yield* disconnect(token).pipe(
        Effect.ensuring(Effect.sync(() => clock.mockRestore()))
      );
      expect(response.status).toBe(204);
    })
  );

  it.live("refuses a token that isn't the issuer's", () =>
    Effect.gen(function* () {
      const response = yield* disconnect("not-a-token");
      expect(response.status).toBe(401);
      expect(workos).toEqual([]);
    })
  );
});
