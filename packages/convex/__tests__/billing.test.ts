import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { POLAR_PLAN_IDS } from "../shared/polarPlans";

const mockCustomersCreate = mock().mockResolvedValue({ id: "cust_1" });
const mockCheckoutsCreate = mock().mockResolvedValue({
  url: "https://checkout.example",
});
const mockCustomerSessionsCreate = mock().mockResolvedValue({
  customerPortalUrl: "https://portal.example",
});

mock.module("@polar-sh/sdk", () => ({
  Polar: class {
    customers = { create: mockCustomersCreate };
    checkouts = { create: mockCheckoutsCreate };
    customerSessions = { create: mockCustomerSessionsCreate };
  },
}));

// A deployment that sells plans has a Polar token; without one, checkout
// and the portal refuse before calling Polar. Convex sets every
// deployment's site URL, which Polar's back links start from.
const originalEnv = {
  CONVEX_SITE_URL: process.env.CONVEX_SITE_URL,
  POLAR_ACCESS_TOKEN: process.env.POLAR_ACCESS_TOKEN,
};
beforeEach(() => {
  process.env.POLAR_ACCESS_TOKEN = "polar_test_token";
  process.env.CONVEX_SITE_URL = "https://prod-deployment.convex.site";
});
afterEach(() => {
  for (const [name, value] of Object.entries(originalEnv)) {
    if (value === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = value;
    }
  }
});

describe("billing.ts", () => {
  test("createCheckoutLinkHandler captures checkout start", async () => {
    const module = await import("../billing");
    const ctx = {
      runQuery: mock()
        .mockResolvedValueOnce({
          teakUserId: "user_1",
          email: "user@example.com",
        })
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ id: "cust_1", userId: "user_1" }),
      runMutation: mock().mockResolvedValue(null),
    } as any;

    const url = await module.createCheckoutLinkHandler(ctx, {
      productId: POLAR_PLAN_IDS.production.monthly,
    });

    expect(url).toBe("https://checkout.example");
    expect(mockCheckoutsCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        products: [POLAR_PLAN_IDS.production.monthly],
        // The suite runs as a self-hosted deployment (SITE_URL), whose own
        // app Polar sends people back to.
        returnUrl: "http://localhost:3000/settings/plan",
        successUrl: "http://localhost:3000/settings/plan?checkout=success",
      })
    );
  });

  test("createCheckoutLinkHandler rejects arbitrary Polar products", async () => {
    mockCheckoutsCreate.mockClear();
    const module = await import("../billing");
    const ctx = {
      runQuery: mock().mockResolvedValue({
        teakUserId: "user_1",
        email: "user@example.com",
      }),
      runMutation: mock().mockResolvedValue(null),
    } as any;

    await expect(
      module.createCheckoutLinkHandler(ctx, { productId: "prod_attacker" })
    ).rejects.toThrow("Invalid product");
    expect(mockCheckoutsCreate).not.toHaveBeenCalled();
  });

  test("createCustomerPortalHandler captures portal open", async () => {
    const module = await import("../billing");
    const { polar } = await import("../billing/polar");
    polar.getCurrentSubscription = mock().mockResolvedValue({
      status: "active",
      customerId: "cust_1",
    });

    const ctx = {
      runQuery: mock().mockResolvedValue({
        teakUserId: "user_1",
        email: "user@example.com",
      }),
    } as any;

    const url = await module.createCustomerPortalHandler(ctx);

    expect(url).toBe("https://portal.example");
  });

  test("with billing off, checkout and the portal are refused before Polar is called", async () => {
    mockCheckoutsCreate.mockClear();
    mockCustomerSessionsCreate.mockClear();
    const module = await import("../billing");
    const ctx = { runQuery: mock(), runMutation: mock() } as any;
    process.env.BILLING_DISABLED = "true";
    try {
      for (const run of [
        () =>
          module.createCheckoutLinkHandler(ctx, {
            productId: POLAR_PLAN_IDS.production.monthly,
          }),
        () => module.createCustomerPortalHandler(ctx),
      ]) {
        const error = await run().catch((caught: unknown) => caught);
        expect((error as { data?: unknown }).data).toEqual(
          module.BILLING_DISABLED_ERROR
        );
      }
      expect(ctx.runQuery).not.toHaveBeenCalled();
      expect(mockCheckoutsCreate).not.toHaveBeenCalled();
      expect(mockCustomerSessionsCreate).not.toHaveBeenCalled();
    } finally {
      delete process.env.BILLING_DISABLED;
    }
  });
});
