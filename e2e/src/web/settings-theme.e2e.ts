import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { gotoApp, reloadApp } from "../helpers/app";
import type { Browser } from "../helpers/test";
import { expect, test } from "./fixtures";

const documentTheme = (browser: Browser) =>
  browser.evaluate(() => ({
    dark: document.documentElement.classList.contains("dark"),
    scheme: document.documentElement.style.colorScheme,
  }));

test("a theme picked in Appearance stays after a reload and on every page", ({
  browser,
  screen,
  webAccount: _signedIn,
}) =>
  runSpec(
    Effect.gen(function* () {
      yield* gotoApp(browser, "/settings/appearance");
      const theme = screen.getByRole("group", "Theme");
      const dark = theme.getByRole("button", "Use dark theme");
      yield* Effect.promise(() =>
        expect(
          theme.getByRole("button", "Use system theme", { pressed: true })
        ).toBeVisible({ timeout: 30_000 })
      );

      yield* Effect.promise(() => dark.click());
      yield* Effect.promise(() =>
        expect(dark).toHaveAttribute("aria-pressed", "true")
      );
      yield* Effect.promise(() => expect(dark).toBeFocused());
      yield* Effect.promise(() =>
        expect
          .poll(() => documentTheme(browser))
          .toEqual({ dark: true, scheme: "dark" })
      );

      yield* reloadApp(browser);
      yield* Effect.promise(() =>
        expect(
          screen
            .getByRole("group", "Theme")
            .getByRole("button", "Use dark theme")
        ).toHaveAttribute("aria-pressed", "true", { timeout: 30_000 })
      );
      expect(yield* Effect.promise(() => documentTheme(browser))).toEqual({
        dark: true,
        scheme: "dark",
      });

      yield* gotoApp(browser, `/no-such-page-${Date.now()}`);
      yield* Effect.promise(() =>
        expect(screen.getByRole("heading", "Page not found")).toBeVisible({
          timeout: 30_000,
        })
      );
      expect(yield* Effect.promise(() => documentTheme(browser))).toEqual({
        dark: true,
        scheme: "dark",
      });

      yield* gotoApp(browser, "/settings/appearance");
      const light = screen
        .getByRole("group", "Theme")
        .getByRole("button", "Use light theme");
      yield* Effect.promise(() => light.click());
      yield* Effect.promise(() =>
        expect(light).toHaveAttribute("aria-pressed", "true")
      );
      yield* Effect.promise(() =>
        expect
          .poll(() => documentTheme(browser))
          .toEqual({ dark: false, scheme: "light" })
      );
    })
  ));
