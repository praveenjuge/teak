import { gotoApp } from "../helpers/app";
import { type Browser, describe } from "../helpers/test";
import { expect, test } from "./fixtures";

// Folders and the tag summary come with every full page load's server
// render (apps/web/src/lib/firstLoadQueries.ts), which a browser route can't
// reach, and seeded data stays when the browser's own read fails.

const SUMMARY = "**/v1/tags/summary";
const INTERNAL = {
  status: 500,
  json: { code: "INTERNAL", error: "Something went wrong" },
};

// `GET /v1/tags/summary` reads the summary; `POST` asks for a new one.
const routeSummary = (
  browser: Browser,
  { get, post }: { get?: object; post?: object }
) =>
  browser.route(SUMMARY, (route) => {
    const answer = route.request.method === "GET" ? get : post;
    return answer ? route.fulfill(answer) : route.continue();
  });

describe("Reads that fail", () => {
  test("Tags stops loading and offers a retry when no summary arrives", async ({
    browser,
    screen,
    webAccount: _signedIn,
  }) => {
    // No summary yet, and every request for one fails.
    await routeSummary(browser, {
      get: { json: { summary: null } },
      post: INTERNAL,
    });
    await gotoApp(browser, "/tags");
    const failure = screen.getByRole("main").getByRole("alert");
    await expect(failure.getByText("Couldn't load your tags.")).toBeVisible({
      timeout: 30_000,
    });
    await expect(failure.getByRole("button", "Try again")).toBeVisible();
    await expect(screen.getByRole("list", "Loading tags")).toHaveCount(0);

    // A summary that arrives later replaces the message. A read the page
    // makes on its own (live updates, focus) can bring it before the click.
    await browser.unroute(SUMMARY);
    const tryAgain = failure.getByRole("button", "Try again");
    if ((await tryAgain.count()) > 0) {
      await tryAgain.click({ timeout: 5000 }).catch(() => undefined);
    }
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
    await routeSummary(browser, { get: INTERNAL });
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
