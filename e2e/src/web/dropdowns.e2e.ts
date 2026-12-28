import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { gotoApp } from "../helpers/app";
import type { Browser } from "../helpers/test";
import { expect, test } from "./fixtures";

const CODE = "**/app/assets/**";
/** With no new file for this long, the page has loaded all it will. */
const QUIET_MS = 1500;

const codeSettled = (browser: Browser) =>
  Effect.promise(() =>
    expect
      .poll(
        () =>
          browser.evaluate((quiet) => {
            const ends = performance
              .getEntriesByType("resource")
              .filter(({ name }) => name.includes("/app/assets/"))
              .map((entry) => (entry as PerformanceResourceTiming).responseEnd);
            return performance.now() - Math.max(0, ...ends) > quiet;
          }, QUIET_MS),
        { timeout: 20_000 }
      )
      .toBe(true)
  );

test("a menu's first open doesn't wait for its code", ({
  browser,
  library,
  screen,
}) =>
  runSpec(
    Effect.gen(function* () {
      yield* Effect.promise(() =>
        library.client.folders.create({ name: "Menus" })
      );
      const card = yield* library.create("Card with a menu");
      const tile = `[data-card-shell]:has([data-card-id="${card}"])`;

      yield* gotoApp(browser, "/");
      yield* Effect.promise(() => expect(browser.locator(tile)).toBeVisible());
      yield* codeSettled(browser);
      // From here no code arrives: a menu that still needs some can't open.
      yield* Effect.promise(() =>
        browser.route(CODE, (route) => route.abort())
      );

      const opens = Effect.fnUntraced(function* (button: string, row: string) {
        const item = screen.getByRole("menuitem", row);
        yield* Effect.promise(() => browser.locator(button).first().click());
        yield* Effect.promise(() => expect(item).toBeVisible());
        yield* Effect.promise(() => browser.keyboard.press("Escape"));
        yield* Effect.promise(() => expect(item).toBeHidden());
      });
      yield* Effect.promise(() => browser.locator(tile).hover());
      yield* opens(`${tile} [aria-haspopup="menu"]`, "Copy text");
      yield* opens(
        '[data-sidebar="menu-action"][aria-haspopup="menu"]',
        "Delete"
      );
      yield* opens(
        '[data-sidebar="menu-button"][aria-haspopup="menu"]',
        "Upload files"
      );
    })
  ));

test("dropdowns show at once, without an animation", ({
  browser,
  library,
  screen,
}) =>
  runSpec(
    Effect.gen(function* () {
      const card = yield* library.create("Card with a menu");
      const tile = `[data-card-id="${card}"]`;

      const menu = '[data-slot="dropdown-menu-content"][data-open]';
      const press = (selector: string) =>
        Effect.promise(() => browser.locator(selector).click());
      const escape = Effect.promise(() => browser.keyboard.press("Escape"));
      const expectStill = Effect.fnUntraced(function* (popup: string) {
        yield* Effect.promise(() =>
          expect(browser.locator(popup)).toBeVisible()
        );
        const motion = yield* Effect.promise(() =>
          browser.evaluate((selector) => {
            const style = getComputedStyle(
              document.querySelector(selector) as Element
            );
            return `${style.animationName} ${style.transitionDuration}`;
          }, popup)
        );
        expect(motion, popup).toBe("none 0s");
      });

      yield* gotoApp(browser, "/");
      yield* Effect.promise(() => expect(browser.locator(tile)).toBeVisible());

      yield* press(".view-menu-trigger");
      yield* expectStill(menu);
      yield* escape;
      yield* Effect.promise(() => expect(browser.locator(menu)).toBeHidden());

      yield* Effect.promise(() => screen.getByRole("combobox").fill("tag:"));
      yield* expectStill(".suggestions");
      yield* escape;

      yield* press(tile);
      yield* press('[role="dialog"] [data-slot="dropdown-menu-trigger"]');
      yield* expectStill(menu);
      // Nothing comes after the menu's last action.
      yield* Effect.promise(() =>
        expect(
          browser.locator(`${menu} > [role="menuitem"]:last-child`)
        ).toBeVisible()
      );

      yield* gotoApp(browser, "/settings/appearance");
      yield* Effect.promise(() =>
        browser.locator('[data-slot="select-trigger"]').first().click()
      );
      yield* expectStill('[data-slot="select-content"][data-open]');
    })
  ));
