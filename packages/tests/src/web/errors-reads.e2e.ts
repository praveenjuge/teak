import { gotoApp } from "../helpers/app";
import { type Browser, describe } from "../helpers/test";
import { expect, test } from "./fixtures";

// Folders and the tag summary come with every full page load's server
// render (apps/web/src/lib/firstLoadQueries.ts), which a browser route can't
// reach, and seeded data stays when the browser's own read fails.

// The app API answers a function that throws with 500 and this body.
const failWith500 = (browser: Browser, fn: string) =>
  browser.route(`**/app/${fn}`, (route) =>
    route.fulfill({
      status: 500,
      json: { code: "INTERNAL", error: "Something went wrong" },
    })
  );

describe("Reads that fail", () => {
  test("Tags stops loading and offers a retry when no summary arrives", async ({
    browser,
    screen,
    webAccount: _signedIn,
  }) => {
    // No summary yet, and every request for one fails.
    await browser.route("**/app/tags/listTagSummary", (route) =>
      route.fulfill({ json: null })
    );
    await failWith500(browser, "tags/requestTagSummary");
    await gotoApp(browser, "/tags");
    const failure = screen.getByRole("main").getByRole("alert");
    await expect(failure.getByText("Couldn't load your tags.")).toBeVisible({
      timeout: 30_000,
    });
    await expect(failure.getByRole("button", "Try again")).toBeVisible();
    await expect(screen.getByRole("list", "Loading tags")).toHaveCount(0);

    // A summary that arrives later replaces the message.
    await browser.unroute("**/app/tags/listTagSummary");
    await browser.unroute("**/app/tags/requestTagSummary");
    await failure.getByRole("button", "Try again").click();
    await expect(screen.getByText("Couldn't load your tags.")).toHaveCount(0, {
      timeout: 30_000,
    });
  });

  test("a page whose read fails shows the error in place of the page", async ({
    browser,
    screen,
    webAccount: _signedIn,
  }) => {
    // A full page load gets the summary from the server render, so open Tags
    // from the sidebar, where the browser reads it.
    await gotoApp(browser, "/");
    await failWith500(browser, "tags/listTagSummary");
    await screen
      .getByRole("navigation", "Menu")
      .getByRole("link", "Tags")
      .click();
    await expect(browser).toHaveURL("/tags");
    const failure = screen.getByRole("main").getByRole("alert");
    await expect(
      failure.getByText("Something went wrong. Please try again.")
    ).toBeVisible({ timeout: 30_000 });
    await expect(failure.getByRole("button", "Try again")).toBeVisible();
    await expect(
      screen.getByRole("navigation", "Menu").getByRole("link", "Everything")
    ).toBeVisible();
  });
});
