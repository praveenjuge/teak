import { POLAR_PLAN_IDS } from "@teak/shared/account/polarPlans";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { validateKey } from "../global/apiKeys";
import * as globalSchema from "../global/schema";
import { USER_ID } from "../test/authKit";
import { fakeBucket } from "../test/bucket";
import { selectRows, testGlobal, updateRows } from "../test/storage";
import {
  doc,
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../test/vaultScenario";
import { asUser, documents } from "../test/writeCalls";
import { backupKey } from "../vault/backup";
import * as vault from "../vault/schema";
import { eq } from "../vault/sqlExpr";
import { vaultRun } from "../vault/vaultSql";
import { accountDeletion } from "./deletion";
import { vaultIsDeleting } from "./facts";

// The account writes (src/backend/account): API keys, Settings' switches,
// signed-in devices and account deletion, each checked against what it
// leaves in the vault and D1.

let world: Scenario;
const realFetch = globalThis.fetch;

beforeEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      world = yield* scenario();
      yield* world.put("users", [userDoc()]);
    })
  )
);

afterEach(() => {
  globalThis.fetch = realFetch;
});

const global = () => testGlobal(world.d1);
const workosEnv = { WORKOS_API_KEY: "sk_test_workos" };

/** WorkOS's Management API, answering what each test needs. */
const fakeWorkos = (
  answer: (request: Request) => Response | Promise<Response>
) => {
  const calls: string[] = [];
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const request = new Request(input, init);
        calls.push(`${request.method} ${new URL(request.url).pathname}`);
        return yield* Effect.promise(() => Promise.resolve(answer(request)));
      })
    )) as typeof fetch;
  return calls;
};

const outbox = () => documents(world, vault.workflowDispatches);

interface PolarCall {
  body: unknown;
  method: string;
  path: string;
  version: string | null;
}

/** Polar's sandbox API, answering each path with `answers[path]`. */
const fakePolar = (answers: Record<string, () => Response>) => {
  const calls: PolarCall[] = [];
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const request = new Request(input, init);
        const url = new URL(request.url);
        expect(url.origin).toBe("https://sandbox-api.polar.sh");
        const text = yield* Effect.promise(() => request.text());
        calls.push({
          method: request.method,
          path: `${url.pathname}${url.search}`,
          version: request.headers.get("polar-version"),
          body: text ? JSON.parse(text) : null,
        });
        const answer = answers[`${request.method} ${url.pathname}`];
        return answer ? answer() : new Response("{}", { status: 500 });
      })
    )) as typeof fetch;
  return calls;
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const polarEnv = {
  POLAR_ACCESS_TOKEN: "polar_oat_test",
  POLAR_SERVER: "sandbox",
};

describe("API keys", () => {
  it.live(
    "mint a key whose hash D1 checks, list it masked, and revoke it",
    () =>
      Effect.gen(function* () {
        const created = yield* asUser(world, "createApiKey", {
          body: { name: "  Laptop \n script " },
        });
        expect(created.status).toBe(201);
        const { key, id, keyPrefix } = created.body;
        expect(key).toMatch(/^teakapi_secret_live_[0-9a-f]{8}_[0-9a-f]{64}$/);
        expect(created.body).toMatchObject({
          name: "Laptop script",
          access: "full_access",
          status: "active",
        });
        const validated = yield* validateKey(global(), key, Date.now());
        expect(validated).toMatchObject({ keyId: id, ownerId: TEAK_USER });

        const listed = yield* asUser(world, "listApiKeys");
        expect(listed.status).toBe(200);
        expect(listed.body.items).toEqual([
          expect.objectContaining({
            id,
            keyPrefix,
            maskedKey: `teakapi_secret_live_${keyPrefix}_••••••••`,
            status: "active",
          }),
        ]);

        expect(
          (yield* asUser(world, "revokeApiKey", { params: { keyId: id } }))
            .status
        ).toBe(204);
        expect(yield* validateKey(global(), key, Date.now())).toBe(false);
        expect((yield* asUser(world, "listApiKeys")).body.items).toEqual([]);
      })
  );

  it.live("regenerating keeps the name and retires the old key", () =>
    Effect.gen(function* () {
      const first = yield* asUser(world, "createApiKey", {
        body: { name: "CI" },
      });
      const rotated = yield* asUser(world, "rotateApiKey", {
        params: { keyId: first.body.id },
      });
      expect(rotated.status).toBe(200);
      expect(rotated.body.name).toBe("CI");
      expect(rotated.body.id).not.toBe(first.body.id);
      expect(yield* validateKey(global(), first.body.key, Date.now())).toBe(
        false
      );
      expect(
        yield* validateKey(global(), rotated.body.key, Date.now())
      ).toBeTruthy();
      const missing = yield* asUser(world, "rotateApiKey", {
        params: { keyId: first.body.id },
      });
      expect(missing.status).toBe(500);
    })
  );

  it.live("stops at ten active keys, and at the minting limit", () =>
    Effect.gen(function* () {
      for (let i = 0; i < 10; i++) {
        yield* vaultRun(world.writeStores.vault.sql`DELETE FROM rate_limits`);
        expect(
          (yield* asUser(world, "createApiKey", { body: {} })).status
        ).toBe(201);
      }
      yield* vaultRun(world.writeStores.vault.sql`DELETE FROM rate_limits`);
      const full = yield* asUser(world, "createApiKey", { body: {} });
      expect(full.status).toBe(500);
      const revoked = yield* asUser(world, "revokeAllApiKeys");
      expect(revoked.body).toEqual({ hasMore: false, revokedCount: 10 });
      expect((yield* asUser(world, "listApiKeys")).body.items).toEqual([]);
    })
  );
});

describe("Settings", () => {
  it.live("Save by email needs a verified sign-in address", () =>
    Effect.gen(function* () {
      yield* updateRows(
        global(),
        globalSchema.users,
        { emailVerified: false },
        eq(globalSchema.users.teakUserId, TEAK_USER)
      );
      const refused = yield* asUser(world, "setEmailSaving", {
        body: { enabled: true },
      });
      expect(refused.body.code).toBe("EMAIL_UNVERIFIED");
    })
  );
});

describe("Signed-in devices", () => {
  it.live("lists live sessions as Settings shows them", () =>
    Effect.gen(function* () {
      const calls = fakeWorkos(() =>
        Response.json({
          data: [
            {
              id: "session_01CURRENT",
              user_id: USER_ID,
              status: "active",
              user_agent:
                "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15",
              created_at: "2026-12-01T00:00:00.000Z",
              updated_at: "2026-12-02T00:00:00.000Z",
              expires_at: "2099-01-01T00:00:00.000Z",
            },
            {
              id: "session_01ENDED",
              user_id: USER_ID,
              status: "revoked",
              user_agent: null,
              created_at: "2026-11-01T00:00:00.000Z",
              expires_at: "2099-01-01T00:00:00.000Z",
            },
          ],
          list_metadata: { after: null },
        })
      );
      const answer = yield* asUser(world, "listSessions", { env: workosEnv });
      expect(answer.status).toBe(200);
      expect(answer.body).toEqual({
        items: [
          {
            id: "session_01CURRENT",
            name: "Safari on macOS",
            agent: { kind: "browser", browser: "safari", os: "macos" },
            signedInAt: Date.parse("2026-12-01T00:00:00.000Z"),
            lastActiveAt: Date.parse("2026-12-02T00:00:00.000Z"),
            current: false,
          },
        ],
        pageInfo: { hasMore: false, nextCursor: null },
      });
      expect(calls).toEqual([`GET /user_management/users/${USER_ID}/sessions`]);
    })
  );
});

describe("Billing", () => {
  const PRO = POLAR_PLAN_IDS.development.monthly;

  it.live(
    "a checkout link makes the Polar customer once, then a checkout for it",
    () =>
      Effect.gen(function* () {
        const calls = fakePolar({
          "POST /v1/customers/": () => json({ id: "cus_new" }, 201),
          "POST /v1/checkouts/": () =>
            json({ url: "https://sandbox.polar.sh/checkout/polar_c_1" }, 201),
        });
        const first = yield* asUser(world, "createCheckout", {
          body: { productId: PRO },
          env: polarEnv,
        });
        expect(first.status).toBe(200);
        expect(first.body).toEqual({
          url: "https://sandbox.polar.sh/checkout/polar_c_1",
        });
        const [customer, checkout] = calls;
        expect(calls).toHaveLength(2);
        expect(customer).toMatchObject({
          method: "POST",
          path: "/v1/customers/",
          version: "2026-10",
          body: {
            email: expect.any(String),
            metadata: { userId: TEAK_USER },
          },
        });
        expect(checkout).toEqual({
          method: "POST",
          path: "/v1/checkouts/",
          version: "2026-10",
          body: {
            products: [PRO],
            allow_discount_codes: true,
            customer_id: "cus_new",
            success_url:
              "https://teakvault.com/app/settings/plan?checkout=success",
            return_url: "https://teakvault.com/app/settings/plan",
          },
        });
        expect(
          yield* selectRows(global(), globalSchema.billingCustomers)
        ).toEqual([{ id: "cus_new", userId: TEAK_USER, metadata: null }]);

        yield* asUser(world, "createCheckout", {
          body: { productId: PRO },
          env: polarEnv,
        });
        expect(calls.slice(2).map((call) => call.path)).toEqual([
          "/v1/checkouts/",
        ]);
      })
  );

  it.live("a checkout Polar refuses fails, and is reported", () =>
    Effect.gen(function* () {
      fakePolar({
        "POST /v1/customers/": () => json({ id: "cus_new" }, 201),
        "POST /v1/checkouts/": () =>
          json({ detail: [{ msg: "bad", type: "value_error" }] }, 422),
      });
      const refused = yield* asUser(world, "createCheckout", {
        body: { productId: PRO },
        env: polarEnv,
      });
      expect(refused.status).toBe(500);
      expect(JSON.stringify(outbox())).toContain("checkout_failed");
    })
  );

  it.live("a checkout answer without a link fails, and is reported", () =>
    Effect.gen(function* () {
      fakePolar({
        "POST /v1/customers/": () => json({ id: "cus_new" }, 201),
        "POST /v1/checkouts/": () => json({ id: "chk_1" }, 201),
      });
      const unread = yield* asUser(world, "createCheckout", {
        body: { productId: PRO },
        env: polarEnv,
      });
      expect(unread.status).toBe(500);
      expect(JSON.stringify(outbox())).toContain("checkout_failed");
    })
  );

  it.live(
    "the billing portal opens a customer session for the subscription's customer",
    () =>
      Effect.gen(function* () {
        yield* world.put("polar:customers", [
          { id: "cus_1", userId: TEAK_USER, metadata: {} },
        ]);
        yield* world.put("polar:subscriptions", [
          {
            id: "sub_1",
            customerId: "cus_1",
            createdAt: "2026-12-01T00:00:00.000Z",
            modifiedAt: null,
            amount: 500,
            currency: "usd",
            recurringInterval: "month",
            status: "active",
            currentPeriodStart: "2026-12-01T00:00:00.000Z",
            currentPeriodEnd: null,
            cancelAtPeriodEnd: false,
            startedAt: null,
            endedAt: null,
            productId: PRO,
            checkoutId: null,
            metadata: {},
          },
        ]);
        yield* world.put("polar:products", [
          {
            id: PRO,
            createdAt: "2026-01-01T00:00:00.000Z",
            modifiedAt: null,
            description: null,
            name: "Pro",
            isRecurring: true,
            isArchived: false,
            organizationId: "org_1",
            prices: [],
            medias: [],
          },
        ]);
        const calls = fakePolar({
          "POST /v1/customer-sessions/": () =>
            json(
              { customer_portal_url: "https://sandbox.polar.sh/portal/s_1" },
              201
            ),
        });
        const portal = yield* asUser(world, "createBillingPortal", {
          env: polarEnv,
        });
        expect(portal.status).toBe(200);
        expect(portal.body).toEqual({
          url: "https://sandbox.polar.sh/portal/s_1",
        });
        expect(calls).toEqual([
          {
            method: "POST",
            path: "/v1/customer-sessions/",
            version: "2026-10",
            body: {
              customer_id: "cus_1",
              return_url: "https://teakvault.com/app/settings/plan",
            },
          },
        ]);
      })
  );
});

describe("Account deletion", () => {
  let backups: ReturnType<typeof fakeBucket>;
  beforeEach(() => {
    backups = fakeBucket();
  });
  const deps = () => ({
    env: { ...world.env, ...workosEnv, VAULT_BACKUPS: backups.bucket },
    global: global(),
    now: Date.now,
    stores: world.writeStores,
    teakUserId: TEAK_USER,
  });

  it.live("starts: the state, the owner marked, the vault set to run it", () =>
    Effect.gen(function* () {
      const answer = yield* asUser(world, "deleteMe");
      expect(answer.status).toBe(204);
      const [state] = yield* selectRows(
        global(),
        globalSchema.accountDeletionStates
      );
      expect(state).toMatchObject({
        userId: TEAK_USER,
        stage: 0,
        generation: 1,
        workosUserId: USER_ID,
      });
      const [owner] = yield* selectRows(global(), globalSchema.users);
      expect(owner?.deletionStartedAt).toBe(state?.startedAt ?? -1);
      expect(yield* vaultIsDeleting(world.writeStores.vault)).toBe(true);
      expect((yield* asUser(world, "deleteMe")).status).toBe(204);
    })
  );

  it.live(
    "runs every stage: keys revoked, vault emptied, WorkOS user deleted, owner kept",
    () =>
      Effect.gen(function* () {
        const key = yield* asUser(world, "createApiKey", { body: {} });
        yield* asUser(world, "createCard", {
          body: { content: "A note to forget" },
        });
        yield* asUser(world, "createFolder", { body: { name: "Reading" } });
        yield* world.put("accountStorageObjects", [
          doc("accountStorageObjects", {
            userId: TEAK_USER,
            key: `users/${TEAK_USER}/exports/x.zip`,
          }),
        ]);
        // A card embedded earlier, whose vector the deletion must find.
        yield* world.put("cardEmbeddings", [
          doc("cardEmbeddings", {
            cardId: "k_embedded",
            shard: 0,
          }),
        ]);
        yield* Effect.promise(() =>
          backups.bucket.put(
            backupKey(TEAK_USER, Date.now()),
            new Uint8Array(1)
          )
        );
        yield* Effect.promise(() =>
          backups.bucket.put(
            backupKey("teak_someone_else", 1),
            new Uint8Array(1)
          )
        );
        yield* asUser(world, "deleteMe");
        const calls = fakeWorkos(() => new Response(null, { status: 202 }));

        expect(yield* accountDeletion(deps())).toBeNull();

        expect([...backups.objects.keys()]).toEqual([
          expect.stringContaining("teak_someone_else"),
        ]);

        expect(calls).toEqual([`DELETE /user_management/users/${USER_ID}`]);
        expect(yield* validateKey(global(), key.body.key, Date.now())).toBe(
          false
        );
        expect(documents(world, vault.cards)).toEqual([]);
        expect(documents(world, vault.folders)).toEqual([]);
        expect(documents(world, vault.cardSearchDocuments)).toEqual([]);
        expect(
          yield* selectRows(global(), globalSchema.accountStorageObjects)
        ).toEqual([]);
        expect(
          yield* selectRows(global(), globalSchema.accountDeletionStates)
        ).toEqual([]);
        const [owner] = yield* selectRows(global(), globalSchema.users);
        expect(owner?.deletedAt).toBeNumber();
        expect(owner?.name).toBeNull();
        expect(yield* vaultIsDeleting(world.writeStores.vault)).toBe(false);
        expect(outbox().map((row) => row.kind)).toEqual(
          expect.arrayContaining([
            "deleteAnalyticsPerson",
            "deleteObjects",
            "purgeUserVectors",
          ])
        );
        expect(
          outbox().find((row) => row.kind === "purgeUserVectors")?.params
        ).toEqual({ ids: ["k_embedded"], shard: 0 });
      })
  );

  it.live(
    "anonymizes the owner's Polar customer, and takes a gone one as done",
    () =>
      Effect.gen(function* () {
        yield* world.put("polar:customers", [
          { id: "cus_1", userId: TEAK_USER, metadata: {} },
        ]);
        yield* asUser(world, "deleteMe");
        let polarStatus = 404;
        const calls = fakeWorkos((request) =>
          new URL(request.url).host === "sandbox-api.polar.sh"
            ? new Response(polarStatus === 204 ? null : "{}", {
                status: polarStatus,
              })
            : new Response(null, { status: 202 })
        );
        const env = { ...deps().env, ...polarEnv };
        expect(yield* accountDeletion({ ...deps(), env })).toBeNull();
        expect(calls).toContain("DELETE /v1/customers/cus_1");

        // A Polar outage is retried, not skipped.
        const other = yield* scenario();
        world = other;
        yield* world.put("users", [userDoc()]);
        yield* world.put("polar:customers", [
          { id: "cus_2", userId: TEAK_USER, metadata: {} },
        ]);
        yield* asUser(world, "deleteMe");
        polarStatus = 500;
        const retryAt = yield* accountDeletion({
          ...deps(),
          env: { ...deps().env, ...polarEnv },
        });
        expect(retryAt).toBeGreaterThan(Date.now());
      })
  );

  it.live(
    "a failed stage is recorded and retried later, where it stopped",
    () =>
      Effect.gen(function* () {
        yield* asUser(world, "deleteMe");
        fakeWorkos(() => new Response("down", { status: 500 }));
        const retryAt = yield* accountDeletion(deps());
        expect(retryAt).toBeGreaterThan(Date.now());
        const [state] = yield* selectRows(
          global(),
          globalSchema.accountDeletionStates
        );
        expect(state?.stage).toBe(4);
        expect(state?.failureCode).toBe("account_deletion_stage_4_failed");
        expect(yield* accountDeletion(deps())).toBe(retryAt);
        fakeWorkos(() =>
          Response.json(
            { code: "entity_not_found", message: "User not found" },
            { status: 404 }
          )
        );
        expect(
          yield* accountDeletion({
            ...deps(),
            now: () => (retryAt ?? 0) + 1,
          })
        ).toBeNull();
      })
  );
});
