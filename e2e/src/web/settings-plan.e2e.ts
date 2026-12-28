import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { answer, pretend, refuse } from "../helpers/answers";
import { appPathname, gotoApp } from "../helpers/app";
import { type Browser, describe } from "../helpers/test";
import { expect, test } from "./fixtures";

// The local stack has no paid accounts, so these change what the account and
// its billing say; the pages, clicks and tabs are real.

const account = (
  browser: Browser,
  change: { [key: string]: string | number }
) =>
  answer(browser, "GET", "/v1/me", (body) => ({
    ...body,
    data: { ...(body.data as typeof change), ...change },
  }));
const billing = (
  browser: Browser,
  change: { enabled?: boolean; subscription: null | { endsAt: string } }
) => answer(browser, "GET", "/v1/billing", (body) => ({ ...body, ...change }));

const POLAR = "https://polar.example.com";
const polarTab = (browser: Browser) =>
  Effect.promise(() =>
    browser.route(`${POLAR}/**`, (route) =>
      route.fulfill({ body: "Polar", contentType: "text/html" })
    )
  );
/** The address of the tab the app opened beside its own. */
const openedTab = (browser: Browser) =>
  Effect.promise(() =>
    expect
      .poll(() => browser.tabs().at(-1)?.url(), { timeout: 15_000 })
      .toContain(POLAR)
  );

describe("Settings: plan and billing", () => {
  test("a full free plan says the limit is reached", ({
    browser,
    screen,
    webAccount: _signedIn,
  }) =>
    runSpec(
      Effect.gen(function* () {
        yield* account(browser, { cardCount: 200 });
        yield* gotoApp(browser, "/settings/plan");
        const current = screen.getByRole("region", "Current plan");
        yield* Effect.promise(() =>
          expect(current.getByText("Limit reached")).toBeVisible()
        );
        yield* Effect.promise(() =>
          expect(current.getByRole("status")).toContainText("card limit")
        );
      })
    ));

  test("checkout opens the picked plan in a new tab, and paying there upgrades this one", ({
    browser,
    screen,
    webAccount: _signedIn,
  }) =>
    runSpec(
      Effect.gen(function* () {
        yield* polarTab(browser);
        const outage = yield* refuse(browser, "POST", "/v1/billing/checkout");
        yield* gotoApp(browser, "/settings/plan");
        const upgrade = screen.getByRole("region", "Upgrade to Pro");
        const checkout = upgrade.getByRole("button", "Continue to checkout");
        const plans = upgrade.getByRole("radio");
        yield* Effect.promise(() => expect(plans.first()).toBeChecked());
        yield* Effect.promise(() => checkout.click());
        yield* Effect.promise(() =>
          expect(
            screen.getByText("Failed to start checkout. Please try again.")
          ).toBeVisible()
        );
        yield* Effect.promise(() =>
          expect.poll(() => browser.tabs().length).toBe(1)
        );
        yield* outage.works;

        const sent = yield* pretend(browser, "POST", "/v1/billing/checkout", {
          json: { url: `${POLAR}/checkout` },
        });
        yield* Effect.promise(() => upgrade.getByText("Monthly").click());
        yield* Effect.promise(() => expect(plans.nth(1)).toBeChecked());
        yield* Effect.promise(() => checkout.click());
        yield* openedTab(browser);
        const monthly = yield* Effect.promise(() => plans.nth(1).inputValue());
        expect(sent.map((body) => JSON.parse(body))).toEqual([
          { productId: monthly },
        ]);

        // Paid in the other tab: this one finds out as they come back to it.
        // A headless tab never counts as hidden, so it is told that it shows.
        yield* account(browser, { plan: "pro" });
        yield* Effect.promise(() =>
          expect
            .poll(() =>
              browser.evaluate(() => {
                document.dispatchEvent(
                  new Event("visibilitychange", { bubbles: true })
                );
                return document.body.textContent?.includes("Welcome to Pro!");
              })
            )
            .toBe(true)
        );
        yield* Effect.promise(() =>
          expect(
            screen.getByRole("button", "Manage subscription")
          ).toBeVisible()
        );
        yield* Effect.promise(() => expect(checkout).toHaveCount(0));
      })
    ));

  test("back from checkout, Plan waits for Pro, then opens the billing portal", ({
    browser,
    screen,
    webAccount: _signedIn,
  }) =>
    runSpec(
      Effect.gen(function* () {
        yield* polarTab(browser);
        yield* gotoApp(browser, "/settings/plan?checkout=success");
        yield* Effect.promise(() =>
          expect(
            screen.getByText("Finishing your upgrade", { exact: false })
          ).toBeVisible()
        );
        yield* Effect.promise(() =>
          expect(
            screen.getByRole("button", "Continue to checkout")
          ).toHaveCount(0)
        );
        yield* account(browser, { cardCount: 1234, plan: "pro" });
        yield* Effect.promise(() =>
          expect(
            screen.getByText("Welcome to Pro!", { exact: false })
          ).toBeVisible({ timeout: 30_000 })
        );
        const current = screen.getByRole("region", "Current plan");
        yield* Effect.promise(() =>
          expect(
            current.getByText("1,234 cards saved", { exact: false })
          ).toBeVisible()
        );
        yield* Effect.promise(() =>
          expect(current.getByRole("progressbar")).toHaveCount(0)
        );
        expect(yield* Effect.promise(() => browser.url())).not.toContain(
          "checkout="
        );

        yield* pretend(browser, "POST", "/v1/billing/portal", {
          json: { url: `${POLAR}/portal` },
        });
        yield* Effect.promise(() =>
          current.getByRole("button", "Manage subscription").click()
        );
        yield* openedTab(browser);
        yield* Effect.promise(() =>
          expect(screen.getByText("Customer portal opened")).toBeVisible()
        );
      })
    ));

  test("a cancelled Pro plan says when it ends, and Plan is gone where nothing is sold", ({
    browser,
    screen,
    webAccount: _signedIn,
  }) =>
    runSpec(
      Effect.gen(function* () {
        yield* account(browser, { plan: "pro" });
        yield* billing(browser, {
          subscription: { endsAt: "2027-01-05T12:00:00.000Z" },
        });
        yield* gotoApp(browser, "/settings/plan");
        yield* Effect.promise(() =>
          expect(screen.getByText("Ends on January 5, 2027")).toBeVisible()
        );
        yield* Effect.promise(() =>
          expect(screen.getByRole("button", "Keep Pro")).toBeVisible()
        );

        yield* Effect.promise(() =>
          browser.unroute({ method: "GET", url: "**/v1/billing" })
        );
        yield* billing(browser, { enabled: false, subscription: null });
        yield* gotoApp(browser, "/settings/plan");
        yield* Effect.promise(() =>
          expect
            .poll(() => browser.url().then(appPathname), { timeout: 15_000 })
            .toBe("/settings")
        );
      })
    ));
});
