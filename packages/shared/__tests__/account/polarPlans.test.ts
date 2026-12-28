import { describe, expect, test } from "bun:test";
import {
  billingReturnUrls,
  getPolarPlanIds,
  isApprovedActiveSubscription,
  isApprovedPolarProductId,
  POLAR_PLAN_IDS,
  subscriptionStatusOf,
} from "../../account/polarPlans";

describe("polarPlans", () => {
  test("checkout accepts every plan it offers, in both environments, and nothing else", () => {
    for (const environment of ["development", "production"] as const) {
      const { monthly, yearly } = getPolarPlanIds(environment);
      expect(isApprovedPolarProductId(monthly)).toBe(true);
      expect(isApprovedPolarProductId(yearly)).toBe(true);
    }
    expect(isApprovedPolarProductId("prod_attacker")).toBe(false);
    expect(isApprovedPolarProductId(undefined)).toBe(false);
  });

  test("premium requires an active approved product", () => {
    expect(
      isApprovedActiveSubscription({
        productId: POLAR_PLAN_IDS.production.yearly,
        status: "active",
      })
    ).toBe(true);
    expect(
      isApprovedActiveSubscription({
        productId: "prod_attacker",
        status: "active",
      })
    ).toBe(false);
    expect(
      isApprovedActiveSubscription({
        productId: POLAR_PLAN_IDS.production.monthly,
        status: "canceled",
      })
    ).toBe(false);
  });

  test("a cancelled Pro plan ends at the close of its period", () => {
    const pro = {
      productId: POLAR_PLAN_IDS.production.monthly,
      status: "active",
      currentPeriodEnd: "2027-01-05T00:00:00.000Z",
    };
    expect(subscriptionStatusOf({ ...pro, cancelAtPeriodEnd: false })).toEqual({
      endsAt: null,
    });
    expect(subscriptionStatusOf({ ...pro, cancelAtPeriodEnd: true })).toEqual({
      endsAt: "2027-01-05T00:00:00.000Z",
    });
    expect(
      subscriptionStatusOf({
        ...pro,
        cancelAtPeriodEnd: true,
        endsAt: "2027-01-04T00:00:00.000Z",
      })
    ).toEqual({ endsAt: "2027-01-04T00:00:00.000Z" });
    expect(subscriptionStatusOf({ ...pro, status: "canceled" })).toBeNull();
    expect(subscriptionStatusOf(null)).toBeNull();
  });

  test("Polar sends people back to Settings › Plan", () => {
    expect(billingReturnUrls("https://teakvault.com/app")).toEqual({
      returnUrl: "https://teakvault.com/app/settings/plan",
      successUrl: "https://teakvault.com/app/settings/plan?checkout=success",
    });
  });
});
