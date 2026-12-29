import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { appHref, appPath, composerOf, gotoApp } from "../helpers/app";
import { describe } from "../helpers/test";
import { expect, test } from "./fixtures";

describe("Pages that can't be shown", () => {
  test("an unknown URL shows Page not found with a way back to the cards", ({
    browser,
    screen,
    webAccount: _signedIn,
  }) =>
    runSpec(
      Effect.gen(function* () {
        yield* gotoApp(browser, `/does-not-exist-${Date.now()}`);
        yield* Effect.promise(() =>
          expect(screen.getByRole("heading", "Page not found")).toBeVisible({
            timeout: 30_000,
          })
        );
        yield* Effect.promise(() =>
          expect(browser).toHaveTitle("Page not found · Teak")
        );
        yield* Effect.promise(() =>
          screen.getByRole("link", "Go to your cards").click()
        );
        yield* Effect.promise(() => expect(browser).toHaveURL(appPath("/")));
        yield* Effect.promise(() =>
          expect(composerOf(screen)).toBeVisible({ timeout: 30_000 })
        );
      })
    ));

  test("a deep link to a card that doesn't exist says so and stays in the library", ({
    browser,
    screen,
    library,
  }) =>
    runSpec(
      Effect.gen(function* () {
        // A real card's id, deleted for good, is one this vault never held again.
        const id = yield* library.create(`gone-${Date.now()}`);
        yield* Effect.promise(() => library.client.cards.delete(id));
        yield* Effect.promise(() =>
          library.client.cards.delete(id, { permanent: true })
        );

        // The message goes by itself, so it is looked for from the start, not
        // once every picture has loaded.
        yield* gotoApp(browser, `/?card=${id}`, "domcontentloaded");
        yield* Effect.promise(() =>
          expect(screen.getByText("Card not found")).toBeVisible({
            timeout: 30_000,
          })
        );
        yield* Effect.promise(() => expect(browser).toHaveURL(appPath("/")));
        yield* Effect.promise(() =>
          expect(screen.getByRole("dialog")).toHaveCount(0)
        );
        yield* Effect.promise(() =>
          expect(screen.getByRole("heading", "Everything")).toBeVisible()
        );
      })
    ));

  test("a page whose files went with a deploy reloads into the new ones without an error", ({
    browser,
    screen,
    webAccount: _signedIn,
  }) =>
    runSpec(
      Effect.gen(function* () {
        yield* Effect.promise(() =>
          browser.addInitScript(() => {
            const log = (entry: string) => {
              const seen = JSON.parse(
                sessionStorage.getItem("e2e:pages") ?? "[]"
              );
              sessionStorage.setItem(
                "e2e:pages",
                JSON.stringify([...seen, entry])
              );
            };
            log(`load ${location.pathname}`);
            new MutationObserver(() => {
              const alert = document.querySelector('[role="alert"]');
              if (alert && !document.documentElement.dataset.e2eAlert) {
                document.documentElement.dataset.e2eAlert = "1";
                log(`error ${alert.textContent}`);
              }
            }).observe(document, { childList: true, subtree: true });
          })
        );
        yield* gotoApp(browser, "/settings");
        const asked = new Set<string>();
        yield* Effect.promise(() =>
          browser.route(/\/assets\/DataSettings-[^/]+\.js$/, (route) => {
            const first = !asked.has(route.request.url);
            asked.add(route.request.url);
            return first
              ? route.fulfill({ status: 404, body: "" })
              : route.continue();
          })
        );

        yield* Effect.promise(() =>
          screen.getByRole("link", "Import & export").click()
        );

        yield* Effect.promise(() =>
          expect(screen.getByRole("heading", "Import & export")).toBeVisible({
            timeout: 30_000,
          })
        );
        // The frame's heading can be there before the page has reloaded.
        const pages = () =>
          browser.evaluate(() =>
            JSON.parse(sessionStorage.getItem("e2e:pages") ?? "[]")
          );
        yield* Effect.promise(() =>
          expect
            .poll(pages)
            .toEqual([
              `load ${appHref("/settings")}`,
              `load ${appHref("/settings/data")}`,
            ])
        );
      })
    ));
});
