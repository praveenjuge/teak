import { beforeAll, describe, expect, test } from "bun:test";
import { POLAR_PLAN_IDS } from "@teak/convex/shared/polarPlans";
import { billingProducts } from "../../global/schema";
import { USER_ID } from "../../test/authKit";
import { callApp, callV1, session } from "../../test/readCalls";
import {
  doc,
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../../test/vaultScenario";

// Sign-in, plan, language, Save by email and connected apps, from a seeded
// vault and D1.

const PRO = POLAR_PLAN_IDS.production.monthly;
let world: Scenario;

const cardsOf = (count: number) =>
  Array.from({ length: count }, (_, index) =>
    doc("cards", {
      userId: TEAK_USER,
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

const subscribed = async (fields: Record<string, unknown> = {}) => {
  const local = await scenario();
  await local.put("users", [userDoc()]);
  await local.put("polar:customers", [
    { id: "cus_1", userId: TEAK_USER, metadata: {} },
  ]);
  await local.put("polar:subscriptions", [subscription(fields)]);
  return local;
};

const addProduct = (local: Scenario, id: string) =>
  local.stores.global.insert(billingProducts).values({
    id,
    createdAt: "2026-01-01T00:00:00.000Z",
    name: "Pro",
    isRecurring: true,
    isArchived: false,
    organizationId: "org_1",
    prices: [],
    medias: [],
  });

beforeAll(async () => {
  world = await scenario();
  await world.put("users", [userDoc({ name: "Stored Name" })]);
  await world.put("cards", cardsOf(3));
  await world.put("userPreferences", [
    doc("userPreferences", { userId: TEAK_USER, locale: "de", updatedAt: 1 }),
  ]);
});

describe("auth", () => {
  test("the signed-in user comes from the token, with the plan's allowance", async () => {
    const { body } = await callApp(world, "auth:getCurrentUser");
    expect(body).toEqual({
      _id: TEAK_USER,
      email: "reader@example.com",
      emailVerified: true,
      name: "Reader",
      image: null,
      hasPremium: false,
      cardCount: 3,
      canCreateCard: true,
    });
  });

  test("an older token without the address reads the owner row", async () => {
    const caller = session({ email: undefined, name: undefined });
    const { body } = await callApp(world, "auth:getAuthUser", {}, { caller });
    expect(body).toMatchObject({
      email: "reader@example.com",
      name: "Stored Name",
    });
  });

  test("signed out, the user reads as null", async () => {
    for (const name of [
      "auth:getAuthUser",
      "auth:getCurrentUser",
      "auth:getCardCreationStatus",
      "settings/preferences:getPreferences",
      "inbound/settings:getMine",
    ] as const) {
      expect(
        (await callApp(world, name, {}, { caller: null })).body
      ).toBeNull();
    }
  });

  test("the auth mode names the client and the default app versions", async () => {
    const { body } = await callApp(world, "auth:getAuthMode");
    expect(body).toEqual({
      primary: "workos",
      signupsDisabled: false,
      accountChangesPaused: false,
      authKitClientId: world.env.WORKOS_CLIENT_ID,
      minimumAppVersions: { android: "1.0.0", apple: "1.0.0" },
    });
  });

  test("a free account at the limit can't create cards", async () => {
    const full = await scenario();
    await full.put("users", [userDoc()]);
    await full.put("userCardUsage", [
      doc("userCardUsage", {
        userId: TEAK_USER,
        activeCardCount: 200,
        isCountExact: true,
        isSaturated: true,
        updatedAt: 1,
      }),
    ]);
    expect((await callApp(full, "auth:getCardCreationStatus")).body).toEqual({
      hasPremium: false,
      canCreateCard: false,
    });
  });
});

describe("plan", () => {
  test("an active subscription to an approved plan is Pro", async () => {
    const local = await subscribed();
    await addProduct(local, PRO);
    expect((await callApp(local, "auth:getCardCreationStatus")).body).toEqual({
      hasPremium: true,
      canCreateCard: true,
    });
  });

  test("a subscription whose product teak-api doesn't hold reads as free, as a failed lookup does on Convex", async () => {
    const local = await subscribed();
    expect(
      (await callApp(local, "auth:getCardCreationStatus")).body.hasPremium
    ).toBe(false);
  });

  test("an expired trial isn't Pro", async () => {
    const local = await subscribed({
      status: "trialing",
      trialEnd: "2020-01-01T00:00:00.000Z",
    });
    await addProduct(local, PRO);
    expect(
      (await callApp(local, "auth:getCardCreationStatus")).body.hasPremium
    ).toBe(false);
  });

  test("a cancelled Pro plan says when it ends", async () => {
    const renewing = await subscribed({
      currentPeriodEnd: "2027-01-05T00:00:00.000Z",
    });
    await addProduct(renewing, PRO);
    expect(
      (await callApp(renewing, "billing:getSubscriptionStatus")).body
    ).toEqual({ endsAt: null });

    const cancelled = await subscribed({
      cancelAtPeriodEnd: true,
      currentPeriodEnd: "2027-01-05T00:00:00.000Z",
    });
    await addProduct(cancelled, PRO);
    expect(
      (await callApp(cancelled, "billing:getSubscriptionStatus")).body
    ).toEqual({ endsAt: "2027-01-05T00:00:00.000Z" });

    expect(
      (await callApp(world, "billing:getSubscriptionStatus")).body
    ).toBeNull();
  });

  test("everyone has Pro while billing is off", async () => {
    const env = { BILLING_DISABLED: "true" } as object;
    expect(
      (await callApp(world, "billing:getBillingStatus", {}, { env })).body
    ).toEqual({ enabled: false });
    expect(
      (await callApp(world, "auth:getCurrentUser", {}, { env })).body
    ).toMatchObject({ hasPremium: true, canCreateCard: true });
  });
});

describe("settings", () => {
  test("the chosen language, or English for one this release lacks", async () => {
    expect(
      (await callApp(world, "settings/preferences:getPreferences")).body
    ).toEqual({ locale: "de" });
    const local = await scenario();
    await local.put("userPreferences", [
      doc("userPreferences", { userId: TEAK_USER, locale: "xx", updatedAt: 1 }),
    ]);
    expect(
      (await callApp(local, "settings/preferences:getPreferences")).body
    ).toEqual({ locale: "en" });
  });

  test("Save by email: the address, the switch and the sender", async () => {
    const local = await scenario();
    await local.put("users", [userDoc({ emailVerified: false })]);
    await local.put("inboundEmailSettings", [
      doc("inboundEmailSettings", {
        userId: TEAK_USER,
        enabled: true,
        createdAt: 1,
        updatedAt: 1,
        lastReceivedAt: 9,
      }),
    ]);
    expect((await callApp(local, "inbound/settings:getMine")).body).toEqual({
      address: "save@in.teakvault.com",
      enabled: true,
      lastReceivedAt: 9,
      sender: "reader@example.com",
      senderVerified: false,
    });
  });
});

describe("workosConsents:listConnections", () => {
  const consent = (fields: Record<string, unknown>) =>
    doc("workosConsents", {
      userId: TEAK_USER,
      workosUserId: USER_ID,
      lastSeenAt: 50,
      ...fields,
    });

  test("pages the caller's apps, newest first, leaving revoked ones out", async () => {
    const local = await scenario();
    await local.put("workosConsents", [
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
    const first = await callApp(local, "workosConsents:listConnections", {
      paginationOpts: { numItems: 2, cursor: null },
    });
    expect(first.body.isDone).toBe(false);
    expect(first.body.page).toEqual([
      {
        consentId: "app_consent_cli",
        clientId: local.env.WORKOS_CONNECT_CLI_CLIENT_ID,
        name: "Teak CLI",
        connectedAt: 3,
        lastUsedAt: 50,
      },
    ]);
    const second = await callApp(local, "workosConsents:listConnections", {
      paginationOpts: { numItems: 2, cursor: first.body.continueCursor },
    });
    expect(second.body.isDone).toBe(true);
    expect(second.body.page).toMatchObject([{ name: "External app" }]);
  });

  test("refuses a signed-out caller and a page size out of range", async () => {
    const args = { paginationOpts: { numItems: 5, cursor: null } };
    expect(
      (
        await callApp(world, "workosConsents:listConnections", args, {
          caller: null,
        })
      ).status
    ).toBe(500);
    expect(
      (
        await callApp(world, "workosConsents:listConnections", {
          paginationOpts: { numItems: 0, cursor: null },
        })
      ).status
    ).toBe(500);
  });
});

describe("/v1/me", () => {
  test("the profile with usage, language and the settings link", async () => {
    const { status, body } = await callV1(world, "getMe");
    expect(status).toBe(200);
    expect(body).toEqual({
      data: {
        id: TEAK_USER,
        email: "reader@example.com",
        name: "Stored Name",
        cardCount: 3,
        cardLimit: 200,
        plan: "free",
        locale: "de",
        settingsUrl: "https://app.teakvault.com/settings",
      },
    });
    const local = await callV1(
      world,
      "getMe",
      {},
      "http://127.0.0.1:5124/v1/me"
    );
    expect(local.body.data.settingsUrl).toBe("http://localhost:3000/settings");
  });

  test("an account without a WorkOS sign-in has no profile", async () => {
    const local = await scenario();
    await local.put("users", [userDoc({ workosUserId: undefined })]);
    expect(await callV1(local, "getMe")).toEqual({
      status: 401,
      body: { code: "UNAUTHORIZED", error: "User profile unavailable" },
    });
  });
});
