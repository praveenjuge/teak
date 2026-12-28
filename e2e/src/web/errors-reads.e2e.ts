import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { appPath, gotoApp } from "../helpers/app";
import { describe } from "../helpers/test";
import { expect, test } from "./fixtures";

// Folders and the tag summary come with every full page load's server
// render (apps/web/src/lib/firstLoadQueries.ts), which a browser route can't
// reach, and seeded data stays when the browser's own read fails.

const SUMMARY = "**/v1/tags/summary";
const INTERNAL = {
  status: 500,
  json: { code: "INTERNAL", error: "Something went wrong" },
};

describe("Reads that fail", () => {
  test("a page whose read fails shows the error in place of the page", ({
    browser,
    screen,
    webAccount: _signedIn,
  }) =>
    runSpec(
      Effect.gen(function* () {
        // A full page load gets the summary from the server render, so open Tags
        // from the sidebar, where the browser reads it.
        yield* gotoApp(browser, "/");
        yield* Effect.promise(() =>
          browser.route(SUMMARY, (route) => route.fulfill(INTERNAL))
        );
        yield* Effect.promise(() =>
          screen
            .getByRole("navigation", "Menu")
            .getByRole("link", "Tags")
            .click()
        );
        yield* Effect.promise(() =>
          expect(browser).toHaveURL(appPath("/tags"))
        );
        const failure = screen.getByRole("main").getByRole("alert");
        yield* Effect.promise(() =>
          expect(
            failure.getByText("Something went wrong. Please try again.")
          ).toBeVisible({ timeout: 30_000 })
        );
        yield* Effect.promise(() =>
          expect(failure.getByRole("button", "Try again")).toBeVisible()
        );
        yield* Effect.promise(() =>
          expect(
            screen
              .getByRole("navigation", "Menu")
              .getByRole("link", "Everything")
          ).toBeVisible()
        );
      })
    ));
});
