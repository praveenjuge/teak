import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { appPath, composerOf, gotoApp } from "../helpers/app";
import type { Browser } from "../helpers/test";
import { expect, test } from "./fixtures";

const OFFLINE_NOTICE = "You're offline. Changes will save when you reconnect.";

/**
 * e2e has no network emulation, so this does what the browser does when the
 * connection drops or comes back: `navigator.onLine` changes and the window
 * hears `offline` or `online`.
 */
const setOnline = (browser: Browser, online: boolean) =>
  Effect.promise(() =>
    browser.evaluate((isOnline: boolean) => {
      Object.defineProperty(navigator, "onLine", {
        configurable: true,
        get: () => isOnline,
      });
      window.dispatchEvent(new Event(isOnline ? "online" : "offline"));
      return null;
    }, online)
  );

test("the offline notice shows while the connection is down and goes on reconnecting", ({
  browser,
  screen,
  webAccount: _signedIn,
}) =>
  runSpec(
    Effect.gen(function* () {
      yield* gotoApp(browser, "/");
      yield* Effect.promise(() =>
        expect(composerOf(screen)).toBeVisible({ timeout: 30_000 })
      );
      yield* Effect.promise(() =>
        expect(screen.getByText(OFFLINE_NOTICE)).toHaveCount(0)
      );

      yield* setOnline(browser, false);
      yield* Effect.promise(() =>
        expect(screen.getByText(OFFLINE_NOTICE)).toBeVisible()
      );
      // It stays for as long as the browser is offline, across pages.
      yield* Effect.promise(() =>
        screen
          .getByRole("navigation", "Menu")
          .getByRole("link", "Favorites")
          .click()
      );
      yield* Effect.promise(() =>
        expect(browser).toHaveURL(appPath("/favorites"))
      );
      yield* Effect.promise(() =>
        expect(screen.getByText(OFFLINE_NOTICE)).toBeVisible()
      );

      yield* setOnline(browser, true);
      yield* Effect.promise(() =>
        expect(screen.getByText(OFFLINE_NOTICE)).toHaveCount(0)
      );
    })
  ));

test("a card favorited or archived while offline changes at once and saves on reconnecting", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const run = Date.now();
      const liked = `Offline favorite ${run}`;
      const put = `Offline archive ${run}`;
      const likedId = yield* library.create(liked);
      const putId = yield* library.create(put);
      const card = (title: string) =>
        screen.getByRole("button", `Text: ${title}`, { exact: false });

      yield* gotoApp(browser, "/");
      yield* Effect.promise(() =>
        expect(card(liked)).toBeVisible({ timeout: 30_000 })
      );
      // The device's journal opens on its own, a moment after the page.
      yield* Effect.promise(() =>
        expect
          .poll(() =>
            browser.evaluate(() =>
              indexedDB
                .databases()
                .then((all) =>
                  all.some(({ name }) => name?.startsWith("teak-sync-"))
                )
            )
          )
          .toBe(true)
      );

      // The network itself stays up here, so a write that tries it is refused.
      yield* Effect.promise(() =>
        browser.route("**/v1/cards/bulk", (route) => route.abort())
      );
      yield* setOnline(browser, false);
      yield* Effect.promise(() => card(liked).focus());
      yield* Effect.promise(() => browser.keyboard.press("f"));
      yield* Effect.promise(() => card(put).focus());
      yield* Effect.promise(() => browser.keyboard.press("e"));
      yield* Effect.promise(() => expect(card(put)).toHaveCount(0));
      yield* Effect.promise(() =>
        expect(screen.getByText("Couldn't", { exact: false })).toHaveCount(0)
      );

      yield* setOnline(browser, true);
      yield* Effect.promise(() =>
        expect
          .poll(
            () =>
              Promise.all([
                library.client.cards.get(likedId),
                library.client.cards.get(putId),
              ]).then(([first, second]) => [
                first.isFavorited,
                second.isArchived,
              ]),
            { timeout: 30_000 }
          )
          .toEqual([true, true])
      );
    })
  ));

test("a note saved while offline shows at once, stays across pages, and arrives on reconnecting", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const text = `Offline note ${Date.now()}`;
      const note = screen.getByText(text);
      const menu = screen.getByRole("navigation", "Menu");
      yield* library.create(`Before ${text}`);
      yield* gotoApp(browser, "/");
      yield* Effect.promise(() =>
        expect(composerOf(screen)).toBeVisible({ timeout: 30_000 })
      );
      yield* Effect.promise(() =>
        expect
          .poll(() =>
            browser.evaluate(() =>
              indexedDB
                .databases()
                .then((all) =>
                  ["teak-sync-", "teak-library-"].every((prefix) =>
                    all.some(({ name }) => name?.startsWith(prefix))
                  )
                )
            )
          )
          .toBe(true)
      );

      yield* setOnline(browser, false);
      yield* Effect.promise(() => composerOf(screen).click());
      yield* Effect.promise(() => browser.keyboard.type(text));
      yield* Effect.promise(() =>
        browser.keyboard.press("ControlOrMeta+Enter")
      );
      yield* Effect.promise(() =>
        expect(composerOf(screen)).not.toContainText(text)
      );
      yield* Effect.promise(() => expect(note).toBeVisible());
      yield* Effect.promise(() => menu.getByRole("link", "Favorites").click());
      yield* Effect.promise(() => expect(note).toHaveCount(0));
      yield* Effect.promise(() => menu.getByRole("link", "Everything").click());
      yield* Effect.promise(() => expect(note).toBeVisible());

      yield* setOnline(browser, true);
      yield* Effect.promise(() =>
        expect
          .poll(
            () =>
              library.client.cards
                .list({ limit: 10 })
                .then(
                  ({ items }) =>
                    items.filter(({ title }) => title === text).length
                ),
            { timeout: 30_000 }
          )
          .toBe(1)
      );
    })
  ));
