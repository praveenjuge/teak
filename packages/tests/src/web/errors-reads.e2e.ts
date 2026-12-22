import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { appPath, gotoApp } from "../helpers/app";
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
  Effect.promise(() =>
    browser.route(SUMMARY, (route) => {
      const answer = route.request.method === "GET" ? get : post;
      return answer ? route.fulfill(answer) : route.continue();
    })
  );

describe("Reads that fail", () => {
  test("Tags stops loading and offers a retry when no summary arrives", ({
    browser,
    screen,
    webAccount: _signedIn,
  }) =>
    runSpec(
      Effect.gen(function* () {
        yield* routeSummary(browser, {
          get: { json: { summary: null } },
          post: INTERNAL,
        });
        yield* gotoApp(browser, "/tags");
        const failure = screen.getByRole("main").getByRole("alert");
        yield* Effect.promise(() =>
          expect(failure.getByText("Couldn't load your tags.")).toBeVisible({
            timeout: 30_000,
          })
        );
        yield* Effect.promise(() =>
          expect(failure.getByRole("button", "Try again")).toBeVisible()
        );
        yield* Effect.promise(() =>
          expect(screen.getByRole("list", "Loading tags")).toHaveCount(0)
        );

        yield* Effect.promise(() => browser.unroute(SUMMARY));
        const tryAgain = failure.getByRole("button", "Try again");
        if ((yield* Effect.promise(() => tryAgain.count())) > 0) {
          yield* Effect.promise(() =>
            tryAgain.click({ timeout: 5000 }).catch(() => undefined)
          );
        }
        yield* Effect.promise(() =>
          expect(screen.getByText("Couldn't load your tags.")).toHaveCount(0, {
            timeout: 30_000,
          })
        );
      })
    ));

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
        yield* routeSummary(browser, { get: INTERNAL });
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
