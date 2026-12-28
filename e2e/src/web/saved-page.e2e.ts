import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { appPath, gotoApp, onScreenText } from "../helpers/app";
import type { Browser } from "../helpers/test";
import {
  expect,
  generateTestContent,
  serviceWorkerTest as test,
} from "./fixtures";

const PAGES_CACHE = "teak-app-pages-v1";

/** The library pages this browser has kept for its next visits. */
const keptPages = (browser: Browser) =>
  browser.evaluate(async (name: string) => {
    if (!(await caches.has(name))) {
      return [];
    }
    const kept = await (await caches.open(name)).keys();
    return kept.map((request) => new URL(request.url).pathname);
  }, PAGES_CACHE);

/** Whether the page on screen came from the browser: the server's has a token. */
const cameFromBrowser = (browser: Browser) =>
  browser.evaluate(() => document.querySelector("#token") === null);

/** Visits the library twice: the first starts the worker that keeps the second. */
const keepLibrary = Effect.fnUntraced(function* (browser: Browser) {
  yield* gotoApp(browser, "/");
  yield* Effect.promise(() =>
    expect
      .poll(() =>
        browser.evaluate(() => Boolean(navigator.serviceWorker.controller))
      )
      .toBe(true)
  );
  yield* gotoApp(browser, "/");
  yield* Effect.promise(() =>
    expect.poll(() => keptPages(browser)).toEqual(["/app"])
  );
});

test("the library opens from the browser, then shows what changed since", ({
  browser,
  library,
  screen,
}) =>
  runSpec(
    Effect.gen(function* () {
      const before = generateTestContent("Before the visit");
      const since = generateTestContent("Since the visit");
      const id = yield* library.create(before);
      yield* keepLibrary(browser);

      yield* gotoApp(browser, "/settings");
      yield* library.create(since);
      yield* gotoApp(browser, "/");
      expect(yield* Effect.promise(() => cameFromBrowser(browser))).toBe(true);
      const tile = browser.locator(`[data-card-id="${id}"]`);
      yield* Effect.promise(() => expect(tile).toBeVisible());
      yield* Effect.promise(() =>
        expect(onScreenText(screen, since)).toBeVisible()
      );
      // Reads that need the session work too.
      yield* Effect.promise(() => tile.click());
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("dialog").getByRole("textbox", "Markdown content")
        ).toContainText(before)
      );
    })
  ));

test("signing out deletes the pages the browser kept", ({
  browser,
  library,
  screen,
}) =>
  runSpec(
    Effect.gen(function* () {
      yield* library.create(generateTestContent("Private"));
      yield* keepLibrary(browser);
      yield* gotoApp(browser, "/settings");
      yield* Effect.promise(() =>
        screen.getByRole("button", "Sign out").click()
      );
      yield* Effect.promise(() =>
        expect(screen.getByLabel("Email")).toBeVisible({ timeout: 30_000 })
      );
      // Back on the app's origin, on a file that starts no app.
      const left = yield* Effect.promise(async () => {
        await browser.goto(appPath("/icon.svg"));
        return keptPages(browser);
      });
      expect(left).toEqual([]);
    })
  ));
