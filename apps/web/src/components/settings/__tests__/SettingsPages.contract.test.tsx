import { describe, expect, mock, test } from "bun:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { TestRouter, testRouter } from "@/__tests__/helpers/router";

const { PlanSettings } = await import("../PlanSettings");

// Settings pages render inside the app's router, on /settings.
const renderSettings = (ui: ReactNode) =>
  renderToStaticMarkup(
    <TestRouter router={testRouter("/settings")}>{ui}</TestRouter>
  );

const checkout = {
  loadingPlanId: null,
  monthlyPlanId: "plan_monthly",
  onCheckout: mock(() => undefined),
  yearlyPlanId: "plan_yearly",
};

describe("PlanSettings", () => {
  test("the free plan shows its usage and the upgrade choice", () => {
    const markup = renderSettings(
      <PlanSettings
        accountLoading={false}
        cardCount={150}
        checkout={checkout}
        hasPremium={false}
        onCreateCustomerPortal={mock(() => Promise.resolve())}
      />
    );

    expect(markup).toContain('role="progressbar"');
    expect(markup).toContain('aria-valuenow="150"');
    expect(markup).toContain('aria-valuemax="200"');
    expect(markup).toContain("150 of 200 cards");
    expect(markup).toContain("50 cards left");
    expect(markup).toContain("Upgrade to Pro");
    expect(markup).toContain("Continue to checkout");
    expect(markup).not.toContain("Manage subscription");
    expect(markup).not.toContain("Everything, unlimited.");
  });

  test("a full free plan says so", () => {
    const markup = renderSettings(
      <PlanSettings
        accountLoading={false}
        cardCount={200}
        checkout={checkout}
        hasPremium={false}
        onCreateCustomerPortal={mock(() => Promise.resolve())}
      />
    );

    expect(markup).toContain("Limit reached");
    expect(markup).toContain("card limit");
  });

  test("Pro offers the subscription portal instead of checkout", () => {
    const markup = renderSettings(
      <PlanSettings
        accountLoading={false}
        cardCount={1234}
        checkout={checkout}
        hasPremium
        onCreateCustomerPortal={mock(() => Promise.resolve())}
      />
    );

    expect(markup).toContain("Manage subscription");
    expect(markup).toContain("Teak Pro");
    expect(markup).toContain("Everything, unlimited.");
    expect(markup).toContain("Included in your plan");
    expect(markup).toContain("1,234 cards saved");
    expect(markup).not.toContain("Continue to checkout");
    expect(markup).not.toContain('role="progressbar"');
  });

  test("a cancelled Pro plan says when it ends and offers to keep it", () => {
    const markup = renderSettings(
      <PlanSettings
        accountLoading={false}
        cardCount={12}
        checkout={checkout}
        endsAt="2027-01-05T12:00:00.000Z"
        hasPremium
        onCreateCustomerPortal={mock(() => Promise.resolve())}
      />
    );

    expect(markup).toContain("Ends on January 5, 2027");
    expect(markup).toContain("Keep Pro");
    expect(markup).not.toContain("Manage subscription");
  });

  test("back from checkout, the upgrade finishes instead of offering it again", () => {
    const markup = renderSettings(
      <PlanSettings
        accountLoading={false}
        cardCount={12}
        checkout={checkout}
        finishingUpgrade
        hasPremium={false}
        onCreateCustomerPortal={mock(() => Promise.resolve())}
      />
    );

    expect(markup).toContain("Finishing your upgrade");
    expect(markup).not.toContain("Continue to checkout");
  });

  test("shows neither plan while the account loads", () => {
    const markup = renderSettings(
      <PlanSettings
        accountLoading
        cardCount={0}
        checkout={checkout}
        onCreateCustomerPortal={mock(() => Promise.resolve())}
      />
    );

    expect(markup).not.toContain("Free Plan");
    expect(markup).not.toContain("Continue to checkout");
    expect(markup).not.toContain("Manage subscription");
  });
});
