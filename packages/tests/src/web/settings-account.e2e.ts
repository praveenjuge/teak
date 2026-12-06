import { gotoApp, reloadApp } from "../helpers/app";
import { describe } from "../helpers/test";
import { expect, test } from "./fixtures";

const FREE_LIMIT = 200;

describe("Settings: plan and devices", () => {
  test("Plan shows the free plan and counts each new card", async ({
    browser,
    screen,
    library,
  }) => {
    await gotoApp(browser, "/settings/plan");
    const current = screen.getByRole("region", "Current plan");
    await expect(current.getByText("Free Plan")).toBeVisible({
      timeout: 30_000,
    });
    const used = current.getByText(/^\d+ of 200 cards$/);
    await expect(used).toBeVisible();
    const before = Number.parseInt((await used.textContent()) ?? "", 10);
    await expect(
      current.getByText(`${FREE_LIMIT - before} cards left`)
    ).toBeVisible();
    await expect(current.getByRole("progressbar", "Cards used")).toBeVisible();
    await expect(
      screen
        .getByRole("region", "Upgrade to Pro")
        .getByRole("button", "Continue to checkout")
    ).toBeVisible();

    // Another client saves a card; the page reads usage again on load.
    await library.create(`plan-usage ${Date.now()}`);
    await reloadApp(browser);
    await expect(current.getByText(`${before + 1} of 200 cards`)).toBeVisible({
      timeout: 30_000,
    });
    await expect(
      current.getByText(`${FREE_LIMIT - before - 1} cards left`)
    ).toBeVisible();
  });

  test("Devices lists this browser first and signs out the others", async ({
    browser,
    screen,
    webAccount: _signedIn,
  }) => {
    await gotoApp(browser, "/settings/security");
    const devices = screen
      .getByRole("region", "Devices")
      .getByRole("list", "Devices");
    // Signing up also opened sessions outside this browser.
    await expect(devices.getByRole("listitem").nth(1)).toBeVisible({
      timeout: 30_000,
    });
    const first = devices.getByRole("listitem").first();
    await expect(first.getByText("This device")).toBeVisible();
    await expect(first.getByText(/^Signed in /)).toBeVisible();
    await expect(
      first.getByRole("button", /^Sign out .+ \(this device\)$/)
    ).toBeVisible();

    await screen.getByRole("button", "Sign out other devices").click();
    const confirm = screen.getByRole(
      "alertdialog",
      "Sign out all other devices?"
    );
    await expect(
      confirm.getByText("This device stays signed in.", { exact: false })
    ).toBeVisible();
    await confirm.getByRole("button", "Sign out other devices").click();
    await expect(devices.getByRole("listitem")).toHaveCount(1, {
      timeout: 15_000,
    });
    await expect(
      screen.getByRole("button", "Sign out other devices")
    ).toHaveCount(0);

    await reloadApp(browser);
    await expect(devices.getByRole("listitem")).toHaveCount(1, {
      timeout: 30_000,
    });
    await expect(devices.getByText("This device")).toBeVisible();
  });
});
