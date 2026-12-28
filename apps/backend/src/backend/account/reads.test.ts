import { POLAR_PLAN_IDS } from "@teak/shared/account/polarPlans";
import {
  beforeAll,
  describe,
  expect,
  it,
} from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { USER_ID } from "../test/authKit";
import { callV1 } from "../test/readCalls";
import {
  doc,
  putActiveCards,
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../test/vaultScenario";
import { asUser } from "../test/writeCalls";
import { writeLocale } from "../vault/locale";

// Sign-in, plan, language, Save by email and connected apps, from a seeded
// vault and D1.

const PRO = POLAR_PLAN_IDS.production.monthly;
let world: Scenario;

const cardsOf = (count: number) =>
  Array.from({ length: count }, (_, index) =>
    doc("cards", {
      type: "text",
      content: `Card ${index}`,
      createdAt: index,
      updatedAt: index,
    })
  );

const subscription = (fields: Record<string, unknown> = {}) => ({
  id: "sub_1",
  customerId: "cus_1",
  createdAt: "2026-10-12T00:00:00.000Z",
  modifiedAt: null,
  amount: 500,
  currency: "usd",
  recurringInterval: "month",
  status: "active",
  currentPeriodStart: "2026-10-12T00:00:00.000Z",
  currentPeriodEnd: null,
  cancelAtPeriodEnd: false,
  startedAt: null,
  endedAt: null,
  productId: PRO,
  priceId: "price_1",
  checkoutId: null,
  metadata: {},
  ...fields,
});

const subscribed = Effect.fnUntraced(function* (
  fields: Record<string, unknown> = {}
) {
  const local = yield* scenario();
  yield* local.put("users", [userDoc()]);
  yield* local.put("polar:customers", [
    { id: "cus_1", userId: TEAK_USER, metadata: {} },
  ]);
  yield* local.put("polar:subscriptions", [subscription(fields)]);
  return local;
});

const addProduct = (local: Scenario, id: string) =>
  local.put("polar:products", [
    {
      id,
      createdAt: "2026-01-01T00:00:00.000Z",
      modifiedAt: null,
      name: "Pro",
      description: null,
      isRecurring: true,
      isArchived: false,
      organizationId: "org_1",
      prices: [],
      medias: [],
    },
  ]);

beforeAll(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      world = yield* scenario();
      yield* world.put("users", [userDoc({ name: "Stored Name" })]);
      yield* world.put("cards", cardsOf(3));
      yield* writeLocale(world.stores.vault, "de");
    })
  )
);

describe("creating cards", () => {
  it.live("a free account at the limit can't create cards", () =>
    Effect.gen(function* () {
      const full = yield* scenario();
      yield* full.put("users", [userDoc()]);
      yield* putActiveCards(full, 200);
      expect((yield* asUser(full, "getMe")).body.data).toMatchObject({
        plan: "free",
        canCreateCard: false,
      });
    })
  );
});

describe("plan", () => {
  it.live("an active subscription to an approved plan is Pro", () =>
    Effect.gen(function* () {
      const local = yield* subscribed();
      yield* addProduct(local, PRO);
      expect((yield* asUser(local, "getMe")).body.data).toMatchObject({
        plan: "pro",
        canCreateCard: true,
      });
    })
  );

  it.live(
    "a subscription whose product the backend doesn't hold reads as free",
    () =>
      Effect.gen(function* () {
        const local = yield* subscribed();
        expect((yield* asUser(local, "getMe")).body.data.plan).toBe("free");
      })
  );

  it.live("an expired trial isn't Pro", () =>
    Effect.gen(function* () {
      const local = yield* subscribed({
        status: "trialing",
        trialEnd: "2020-01-01T00:00:00.000Z",
      });
      yield* addProduct(local, PRO);
      expect((yield* asUser(local, "getMe")).body.data.plan).toBe("free");
    })
  );

  it.live("a cancelled Pro plan says when it ends", () =>
    Effect.gen(function* () {
      const renewing = yield* subscribed({
        currentPeriodEnd: "2027-01-05T00:00:00.000Z",
      });
      yield* addProduct(renewing, PRO);
      expect((yield* asUser(renewing, "getBilling")).body.subscription).toEqual(
        { endsAt: null }
      );

      const cancelled = yield* subscribed({
        cancelAtPeriodEnd: true,
        currentPeriodEnd: "2027-01-05T00:00:00.000Z",
      });
      yield* addProduct(cancelled, PRO);
      expect(
        (yield* asUser(cancelled, "getBilling")).body.subscription
      ).toEqual({ endsAt: "2027-01-05T00:00:00.000Z" });

      expect((yield* asUser(world, "getBilling")).body.subscription).toBeNull();
    })
  );

  it.live("everyone has Pro while billing is off", () =>
    Effect.gen(function* () {
      const env = { BILLING_DISABLED: "true" } as object;
      expect((yield* asUser(world, "getBilling", { env })).body).toMatchObject({
        enabled: false,
      });
      expect((yield* asUser(world, "getMe", { env })).body.data).toMatchObject({
        plan: "pro",
        canCreateCard: true,
      });
    })
  );
});

describe("connected apps", () => {
  const consent = (fields: Record<string, unknown>) =>
    doc("workosConsents", {
      userId: TEAK_USER,
      workosUserId: USER_ID,
      lastSeenAt: 50,
      ...fields,
    });

  it.live(
    "pages the caller's apps, newest first, leaving revoked ones out",
    () =>
      Effect.gen(function* () {
        const local = yield* scenario();
        yield* local.put("workosConsents", [
          consent({
            consentId: "app_consent_cli",
            clientId: local.env.WORKOS_CONNECT_CLI_CLIENT_ID,
            firstSeenAt: 3,
          }),
          consent({
            consentId: "app_consent_gone",
            clientId: "client_01OTHER",
            firstSeenAt: 2,
            revokedAt: 4,
          }),
          consent({
            consentId: "app_consent_other",
            clientId: "client_01OTHER",
            firstSeenAt: 1,
          }),
        ]);
        const first = yield* asUser(local, "listConnections", {
          query: { limit: "2" },
        });
        expect(first.body.pageInfo.hasMore).toBe(true);
        expect(first.body.items).toEqual([
          {
            consentId: "app_consent_cli",
            clientId: local.env.WORKOS_CONNECT_CLI_CLIENT_ID,
            name: "Teak CLI",
            connectedAt: 3,
            lastUsedAt: 50,
          },
        ]);
        const second = yield* asUser(local, "listConnections", {
          query: { limit: "2", cursor: first.body.pageInfo.nextCursor },
        });
        expect(second.body.pageInfo.hasMore).toBe(false);
        expect(second.body.items).toMatchObject([{ name: "External app" }]);
      })
  );

  it.live("refuses a page size out of range", () =>
    Effect.gen(function* () {
      expect(
        yield* asUser(world, "listConnections", { query: { limit: "0" } })
      ).toMatchObject({ status: 400, body: { code: "INVALID_INPUT" } });
    })
  );
});

describe("/v1/me", () => {
  it.live("an account without a WorkOS sign-in has no profile", () =>
    Effect.gen(function* () {
      const local = yield* scenario();
      yield* local.put("users", [userDoc({ workosUserId: undefined })]);
      expect(yield* callV1(local, "getMe")).toEqual({
        status: 401,
        body: { code: "UNAUTHORIZED", error: "User profile unavailable" },
      });
    })
  );
});
