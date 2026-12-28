import { Effect } from "effect";
import en from "../../../packages/shared/i18n/messages/en.json";
import { runSpec } from "../effect/suite";
import { gotoApp } from "../helpers/app";
import { expect, test } from "./fixtures";

test("the pseudo-locale reaches the sidebar, search and settings", ({
  browser,
  screen,
  webAccount: _account,
}) =>
  runSpec(
    Effect.gen(function* () {
      yield* gotoApp(browser, "/?__locale=en-XA");
      const search = screen.getByRole("combobox", /^\[Šéáŕçĥ/);
      yield* Effect.promise(() =>
        expect(search).toBeVisible({ timeout: 30_000 })
      );

      const english = [
        en.lib.libraryViews.labels.all,
        en.lib.libraryViews.labels.favorites,
        en.lib.libraryViews.labels.archive,
        en.sidebar.nav.tags,
        en.sidebar.nav.settings,
      ];
      const text = yield* Effect.promise(() =>
        browser.evaluate(() => document.body.innerText)
      );
      for (const label of english) {
        expect(text.split("\n")).not.toContain(label);
      }
      expect(text).toContain("[Évéŕýţĥîñĝ");

      yield* gotoApp(browser, "/settings/appearance");
      yield* Effect.promise(() =>
        expect(screen.getByRole("combobox", /^\[Ļáñĝûáĝé/)).toHaveText(
          /English/,
          { timeout: 30_000 }
        )
      );
      yield* Effect.promise(() =>
        browser.evaluate(() => {
          // eslint-disable-next-line unicorn/no-document-cookie -- clears the pseudo-locale for the next spec, as the app itself does.
          document.cookie = "teak-locale=; path=/; max-age=0";
          return null;
        })
      );
    })
  ));
