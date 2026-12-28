import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import {
  appHref,
  appPathname,
  expectVault,
  gotoApp,
  newNote,
  reloadApp,
} from "../helpers/app";
import { expect, test } from "./fixtures";
import { observeNavigation } from "./navigation-observer";

test("keeps home's draft, search and scroll through settings round trips from sign-in", ({
  browser,
  library,
  screen,
  webAccount: email,
}) =>
  runSpec(
    Effect.gen(function* () {
      yield* gotoApp(browser, "/");
      // A note on its way when the page closed waits on the first card.
      yield* newNote({ browser, screen }).pipe(
        Effect.flatMap((editor) =>
          Effect.promise(() => editor.fill("Navigation draft — do not save"))
        )
      );
      yield* reloadApp(browser);
      const draft = browser.locator("[data-new-note-composer] .composer-text");
      yield* Effect.promise(() =>
        expect(draft).toHaveText("Navigation draft — do not save")
      );
      yield* Effect.promise(() => screen.getByRole("link", "Settings").click());
      yield* Effect.promise(() =>
        expect(screen.getByRole("heading", "Settings")).toBeVisible()
      );
      yield* Effect.promise(() =>
        expect(screen.getByText(email)).toBeVisible()
      );
      yield* Effect.promise(() =>
        expect(browser.locator('[data-slot="page-loading"]')).toHaveCount(0)
      );
      yield* library.create("Saved while settings was open");
      yield* Effect.promise(() => browser.back());
      yield* Effect.promise(() =>
        expect(
          screen.getByText("Saved while settings was open").first()
        ).toBeVisible()
      );
      yield* Effect.promise(() =>
        expect(draft).toHaveText("Navigation draft — do not save")
      );

      for (let index = 0; index < 10; index++) {
        const toSettings = yield* observeNavigation(
          browser,
          Effect.promise(() => screen.getByRole("link", "Settings").click()),
          Effect.promise(() =>
            expect(screen.getByRole("heading", "Settings")).toBeVisible()
          )
        );
        expect(toSettings.loading).toEqual([]);

        const toHome = yield* observeNavigation(
          browser,
          Effect.promise(() => browser.back()),
          Effect.promise(() =>
            expect(draft).toHaveText("Navigation draft — do not save")
          )
        );
        expect(toHome.loading).toEqual([]);
      }

      const search = screen.getByRole("combobox", "Search everything", {
        exact: false,
      });
      yield* Effect.promise(() => search.fill("navigation search"));
      yield* Effect.promise(() =>
        browser.evaluate(() => {
          const settingsLink = document.querySelector<HTMLAnchorElement>(
            'a[aria-label="Settings"]'
          );
          settingsLink?.click();
          return null;
        })
      );
      yield* Effect.promise(() =>
        expect(screen.getByRole("heading", "Settings")).toBeVisible()
      );
      yield* Effect.promise(() => browser.back());
      yield* Effect.promise(() =>
        expect(screen.getByRole("button", "Remove navigation")).toBeVisible()
      );
      yield* Effect.promise(() =>
        expect(screen.getByRole("button", "Remove search")).toBeVisible()
      );
      yield* Effect.promise(() =>
        screen.getByRole("button", "Clear all").click()
      );
      yield* Effect.promise(() =>
        expect(screen.getByRole("button", "Remove navigation")).toBeHidden()
      );
      yield* Effect.promise(() =>
        expect(screen.getByRole("button", "Remove search")).toBeHidden()
      );
      yield* Effect.promise(() =>
        expect(draft).toHaveText("Navigation draft — do not save")
      );

      yield* Effect.promise(() =>
        browser.evaluate(() => {
          const spacer = document.createElement("div");
          spacer.dataset.navigationTestSpacer = "";
          spacer.style.height = "2000px";
          document.body.append(spacer);
          window.scrollTo(0, 600);
          return null;
        })
      );
      yield* Effect.promise(() =>
        expect.poll(() => browser.evaluate(() => window.scrollY)).toBe(600)
      );
      yield* Effect.promise(() =>
        browser.evaluate(() => {
          document
            .querySelector<HTMLAnchorElement>('a[aria-label="Settings"]')
            ?.click();
          return null;
        })
      );
      yield* Effect.promise(() =>
        expect(screen.getByRole("heading", "Settings")).toBeVisible()
      );
      yield* Effect.promise(() => browser.back());
      yield* Effect.promise(() =>
        expect.poll(() => browser.evaluate(() => window.scrollY)).toBe(600)
      );
      yield* Effect.promise(() =>
        browser.evaluate(() => {
          const spacer = document.querySelector(
            "[data-navigation-test-spacer]"
          );
          if (!spacer) {
            throw new Error("navigation test spacer is missing");
          }
          spacer.remove();
          return null;
        })
      );

      yield* Effect.promise(() => screen.getByRole("link", "Settings").click());
      yield* Effect.promise(() =>
        expect(screen.getByRole("heading", "Settings")).toBeVisible()
      );
      yield* Effect.promise(() => browser.back());
      yield* Effect.promise(() =>
        expect(draft).toHaveText("Navigation draft — do not save")
      );
      yield* Effect.promise(() => browser.forward());
      yield* Effect.promise(() =>
        expect(screen.getByRole("heading", "Settings")).toBeVisible()
      );
      yield* Effect.promise(() => browser.back());
      yield* Effect.promise(() =>
        expect(draft).toHaveText("Navigation draft — do not save")
      );
    })
  ));

test("loads settings directly for an authenticated session", ({
  browser,
  screen,
  webAccount: _signedIn,
}) =>
  runSpec(
    Effect.gen(function* () {
      yield* gotoApp(browser, "/settings");
      yield* Effect.promise(() =>
        expect(screen.getByRole("heading", "Settings")).toBeVisible()
      );
      yield* Effect.promise(() =>
        expect(screen.getByRole("navigation", "Settings pages")).toBeVisible()
      );
    })
  ));

test("Settings pages link to each other and back through the breadcrumb", ({
  browser,
  screen,
  webAccount: _signedIn,
}) =>
  runSpec(
    Effect.gen(function* () {
      yield* gotoApp(browser, "/");
      yield* expectVault({ browser, screen });
      yield* Effect.promise(() => browser.keyboard.press("g"));
      yield* Effect.promise(() => browser.keyboard.press("s"));
      yield* Effect.promise(() =>
        expect
          .poll(() =>
            runSpec(
              Effect.promise(() => browser.url()).pipe(
                Effect.map((value) => appPathname(value))
              )
            )
          )
          .toBe("/settings")
      );

      const pages = screen.getByRole("navigation", "Settings pages");
      yield* Effect.promise(() =>
        pages.getByRole("link", "Appearance").click()
      );
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("heading", "Appearance", { level: 2 })
        ).toBeVisible()
      );
      yield* Effect.promise(() =>
        expect(pages.getByRole("link", "Appearance")).toHaveAttribute(
          "aria-current",
          "page"
        )
      );

      yield* Effect.promise(() =>
        browser
          .locator(`[data-page-header] a[href="${appHref("/settings")}"]`)
          .first()
          .click()
      );
      yield* Effect.promise(() =>
        expect
          .poll(() =>
            runSpec(
              Effect.promise(() => browser.url()).pipe(
                Effect.map((value) => appPathname(value))
              )
            )
          )
          .toBe("/settings")
      );
    })
  ));
