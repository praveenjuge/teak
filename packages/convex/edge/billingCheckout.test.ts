import polarTest from "@convex-dev/polar/test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { seedWorkosOwner } from "../__tests__/helpers/workosOwner.test-utils";
import { api, components } from "../_generated/api";
import { POLAR_PLAN_IDS } from "../shared/polarPlans";
import { newBackend, workosIdentity } from "./helpers.testUtils";

const polarSdk = vi.hoisted(() => {
  const undeliverable = /(^|\.)(example\.(com|net|org)|test)$/;
  return {
    customersCreate: vi.fn(
      (body: { email: string; metadata: Record<string, string> }) => {
        const domain = body.email.split("@").pop() ?? "";
        if (undeliverable.test(domain)) {
          return Promise.reject(
            new Error(
              `${body.email} is not a valid email address: The domain name ${domain} does not accept email.`
            )
          );
        }
        return Promise.resolve({ id: "cust_sandbox", ...body });
      }
    ),
    customersDelete: vi.fn(() => Promise.resolve()),
    checkoutsCreate: vi.fn(() =>
      Promise.resolve({ url: "https://sandbox.polar.sh/checkout/session" })
    ),
  };
});

vi.mock("@polar-sh/sdk", () => ({
  Polar: class {
    customers = {
      create: polarSdk.customersCreate,
      delete: polarSdk.customersDelete,
    };
    checkouts = { create: polarSdk.checkoutsCreate };
  },
}));

const OWNER = "teak_devowner";

async function setup(email: string) {
  const t = newBackend();
  polarTest.register(t);
  const workosUserId = await seedWorkosOwner(t, OWNER);
  const client = t.withIdentity(workosIdentity(workosUserId, OWNER, { email }));
  return { t, client };
}

const checkout = (client: Awaited<ReturnType<typeof setup>>["client"]) =>
  client.action(api.billing.createCheckoutLink, {
    productId: POLAR_PLAN_IDS.development.monthly,
  });

const syncSubscription = (
  t: Awaited<ReturnType<typeof setup>>["t"],
  customerId: string,
  fields: { cancelAtPeriodEnd?: boolean; currentPeriodEnd?: string } = {}
) =>
  t.run(async (ctx) => {
    const productId = POLAR_PLAN_IDS.development.monthly;
    const now = "2026-10-12T00:00:00.000Z";
    await ctx.runMutation(components.polar.lib.createProduct, {
      product: {
        id: productId,
        createdAt: now,
        modifiedAt: null,
        name: "Teak Pro",
        description: null,
        recurringInterval: "month",
        isRecurring: true,
        isArchived: false,
        organizationId: "org_sandbox",
        prices: [],
        medias: [],
      },
    });
    await ctx.runMutation(components.polar.lib.createSubscription, {
      subscription: {
        id: "sub_sandbox",
        customerId,
        createdAt: now,
        modifiedAt: null,
        amount: 500,
        currency: "usd",
        recurringInterval: "month",
        status: "active",
        currentPeriodStart: now,
        currentPeriodEnd: null,
        cancelAtPeriodEnd: false,
        startedAt: now,
        endedAt: null,
        productId,
        checkoutId: null,
        metadata: {},
        ...fields,
      },
    });
  });

beforeEach(() => {
  // A deployment that sells plans has a Polar token.
  vi.stubEnv("POLAR_ACCESS_TOKEN", "polar_test_token");
  polarSdk.customersCreate.mockClear();
  polarSdk.customersDelete.mockClear();
  polarSdk.checkoutsCreate.mockClear();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("checkout on the shared dev deployment", () => {
  test("gives a seeded example.org account a deliverable Polar customer and syncs its subscription", async () => {
    vi.stubEnv("TEAK_DEV_DEPLOYMENT", "true");
    const { t, client } = await setup("dev+vm-main@example.org");

    await expect(checkout(client)).resolves.toBe(
      "https://sandbox.polar.sh/checkout/session"
    );
    const customer = await polarSdk.customersCreate.mock.results[0]?.value;
    expect(customer).toEqual({
      id: "cust_sandbox",
      email: `teak-dev+${OWNER}@teakvault.com`,
      metadata: { userId: OWNER, email: "dev+vm-main@example.org" },
    });
    // Polar sends people back to the dev app's Settings › Plan.
    expect(polarSdk.checkoutsCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        customerId: "cust_sandbox",
        returnUrl: "http://localhost:3000/settings/plan",
        successUrl: "http://localhost:3000/settings/plan?checkout=success",
      })
    );

    expect(await client.query(api.auth.getCurrentUser, {})).toMatchObject({
      email: "dev+vm-main@example.org",
      hasPremium: false,
    });
    await syncSubscription(t, "cust_sandbox");
    expect(await client.query(api.auth.getCurrentUser, {})).toMatchObject({
      email: "dev+vm-main@example.org",
      hasPremium: true,
    });
  });

  test("keeps a deliverable address as the Polar customer email", async () => {
    vi.stubEnv("TEAK_DEV_DEPLOYMENT", "true");
    const { client } = await setup("owner@teakvault.com");

    await checkout(client);
    expect(polarSdk.customersCreate).toHaveBeenCalledWith({
      email: "owner@teakvault.com",
      metadata: { userId: OWNER },
    });
  });
});

test("outside the dev deployment, checkout sends the account's own email to Polar", async () => {
  const { client } = await setup("dev+vm-main@example.org");

  await expect(checkout(client)).rejects.toThrow("does not accept email");
  expect(polarSdk.customersCreate).toHaveBeenCalledWith({
    email: "dev+vm-main@example.org",
    metadata: { userId: OWNER },
  });
  expect(polarSdk.checkoutsCreate).not.toHaveBeenCalled();
});

test("two checkouts at once both use the one Polar customer Teak keeps", async () => {
  const { client, t } = await setup("owner@teakvault.com");
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started!: () => void;
  const creating = new Promise<void>((resolve) => {
    started = resolve;
  });
  polarSdk.customersCreate
    .mockImplementationOnce(async (body) => {
      started();
      await held;
      return { id: "cust_first", ...body };
    })
    .mockImplementationOnce((body) =>
      Promise.resolve({ id: "cust_second", ...body })
    );

  const first = checkout(client);
  await creating;
  await checkout(client);
  release();
  await first;

  const stored = await t.query(components.polar.lib.getCustomerByUserId, {
    userId: OWNER,
  });
  expect(stored?.id).toBe("cust_second");
  expect(
    polarSdk.checkoutsCreate.mock.calls.map(
      (call) => (call as unknown as [{ customerId: string }])[0].customerId
    )
  ).toEqual(["cust_second", "cust_second"]);
  expect(polarSdk.customersDelete).toHaveBeenCalledWith(
    expect.objectContaining({ id: "cust_first" })
  );
});

test("a cancelled Pro plan says when it ends", async () => {
  const { t, client } = await setup("owner@teakvault.com");
  expect(await client.query(api.billing.getSubscriptionStatus, {})).toBeNull();
  await syncSubscription(t, "cust_sandbox", {
    cancelAtPeriodEnd: true,
    currentPeriodEnd: "2027-01-05T00:00:00.000Z",
  });
  await t.run((ctx) =>
    ctx.runMutation(components.polar.lib.insertCustomer, {
      id: "cust_sandbox",
      userId: OWNER,
      metadata: {},
    })
  );
  expect(await client.query(api.billing.getSubscriptionStatus, {})).toEqual({
    endsAt: "2027-01-05T00:00:00.000Z",
  });
});
