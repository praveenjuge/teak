import { describe, expect, mock, test } from "bun:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { TestRouter, testRouter } from "@/__tests__/helpers/router";

const { SettingsOverview } = await import("../SettingsOverview");
const { PlanSettings } = await import("../PlanSettings");
const { IntegrationsSettings } = await import("../IntegrationsSettings");

// Settings pages render inside the app's router, on /settings.
const renderSettings = (ui: ReactNode) =>
  renderToStaticMarkup(
    <TestRouter router={testRouter("/settings")}>{ui}</TestRouter>
  );

const overviewProps = {
  accountLoading: false,
  apiKeyCount: 0,
  cardCount: 3,
  deviceCount: 2,
  devicesHaveMore: false,
  email: "hello@example.com",
  exportState: {
    canStartNew: true,
    job: null,
    quotaResetMs: 0,
  },
  hasPremium: false,
  inboundEmailEnabled: false,
  locale: "en",
  name: "Ada Lovelace",
  onSignOut: mock(() => undefined),
  signOutLoading: false,
};

const checkout = {
  loadingPlanId: null,
  monthlyPlanId: "plan_monthly",
  onCheckout: mock(() => undefined),
  yearlyPlanId: "plan_yearly",
};

const links = (markup: string) =>
  [...markup.matchAll(/<a[^>]*href="([^"]+)"/g)].map(([, href]) => href);

describe("SettingsOverview", () => {
  test("keeps sign out and the pages available while the account loads", () => {
    const markup = renderSettings(
      <SettingsOverview
        {...overviewProps}
        accountLoading
        apiKeyCount={undefined}
        deviceCount={undefined}
        exportState={undefined}
        inboundEmailEnabled={undefined}
      />
    );

    expect(markup).toContain("Sign out");
    expect(markup).not.toContain("hello@example.com");
    expect(markup).not.toContain("Free Plan");
    expect(markup).toContain('data-slot="setting-value-skeleton"');
    for (const href of [
      "/settings/plan",
      "/settings/appearance",
      "/settings/integrations",
      "/settings/security",
      "/settings/data",
    ]) {
      expect(links(markup)).toContain(href);
    }
  });

  test("shows who is signed in and a summary of every page once loaded", () => {
    const markup = renderSettings(<SettingsOverview {...overviewProps} />);

    expect(markup).toContain("Signed in as");
    expect(markup).toContain(">Ada Lovelace<");
    // The address wraps only before its @, never at a hyphen inside it.
    expect(markup).toContain('title="hello@example.com"');
    expect(markup).toContain(">hello</span><wbr/>");
    expect(markup).toContain(">@example.com<");
    expect(markup.split("Free Plan")).toHaveLength(2);
    expect(markup).toContain("Free Plan · 3 of 200 cards");
    expect(markup).toContain("Save by email off · no API keys");
    expect(markup).toContain("2 devices signed in");
    expect(markup).toContain("Bring cards in, or take them with you");
  });

  test("summarises Pro, a running export and more devices than one page", () => {
    const markup = renderSettings(
      <SettingsOverview
        {...overviewProps}
        apiKeyCount={2}
        deviceCount={25}
        devicesHaveMore
        exportState={{
          canStartNew: false,
          job: {
            createdAt: 1,
            downloadAvailable: false,
            id: "job",
            status: "running",
            updatedAt: 1,
          },
          quotaResetMs: 0,
        }}
        hasPremium
        inboundEmailEnabled
      />
    );

    expect(markup).toContain("Pro · 3 cards");
    expect(markup).toContain("Save by email on · 2 API keys");
    expect(markup).toContain("25+ devices signed in");
    expect(markup).toContain("Export in progress");
    expect(markup).toContain("3 cards saved, with no limit.");
    expect(markup).not.toContain("Upgrade to Pro");
  });

  test("with billing off, shows Pro and unlimited cards without linking Plan", () => {
    const markup = renderSettings(
      <SettingsOverview {...overviewProps} billingEnabled={false} hasPremium />
    );

    expect(markup).toContain("Pro");
    expect(markup).toContain("3 cards saved, with no limit.");
    expect(links(markup)).not.toContain("/settings/plan");
    expect(markup).not.toContain("Upgrade to Pro");
    expect(links(markup)).toContain("/settings/appearance");
  });

  test("shows cards used, the way to upgrade and the shortcuts", () => {
    const markup = renderSettings(<SettingsOverview {...overviewProps} />);

    expect(markup).toContain("Cards used");
    expect(markup).toContain('role="progressbar"');
    expect(markup).toContain('aria-valuenow="3"');
    expect(markup).toMatch(
      /<a[^>]*href="\/settings\/plan"[^>]*>Upgrade to Pro<\/a>/
    );
    expect(markup).toContain("197 cards left");
    expect(markup).toContain("Keyboard shortcuts");
    expect(markup).toContain('aria-label="Keyboard shortcuts"');
  });
});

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

describe("IntegrationsSettings", () => {
  test("lists Save by email, the apps in new tabs, and API keys", () => {
    const markup = renderSettings(
      <IntegrationsSettings
        apiKeys={{
          isLoading: false,
          keys: [],
          onCreateKey: mock(() => Promise.resolve(null)),
          onRevokeKey: mock(() => Promise.resolve()),
          onRotateKey: mock(() => Promise.resolve(null)),
        }}
        inboundEmail={{
          onDisable: mock(() => Promise.resolve()),
          onEnable: mock(() => Promise.resolve()),
          state: {
            address: "save@in.teakvault.com",
            enabled: false,
            lastReceivedAt: null,
            sender: "hello@example.com",
            senderVerified: true,
          },
        }}
      />
    );

    expect(markup).toContain('id="save-by-email"');
    expect(markup).toContain(
      "Send or forward email to Teak, and it&#x27;s saved as cards."
    );
    expect(markup).toMatch(
      /<button[^>]*aria-checked="false"[^>]*aria-label="Save by email"[^>]*role="switch"/
    );
    expect(markup).toContain('id="apps"');
    expect(markup).toMatch(
      /<a[^>]*aria-label="Chrome Get \(opens in a new tab\)"[^>]*>/
    );
    expect(markup).toContain('id="api-keys"');
    expect(markup).toContain("Create key");
    const external = [...markup.matchAll(/<a[^>]*target="_blank"[^>]*>/g)].map(
      ([tag]) => tag
    );
    expect(external.length).toBeGreaterThanOrEqual(6);
    expect(external.every((tag) => tag.includes('rel="noopener"'))).toBe(true);
  });
});
