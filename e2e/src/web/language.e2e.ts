import { Effect } from "effect";
import deCatalog from "../../../packages/shared/i18n/messages/de.json";
import en from "../../../packages/shared/i18n/messages/en.json";
import { runSpec } from "../effect/suite";
import { refuse } from "../helpers/answers";
import { gotoApp, reloadApp } from "../helpers/app";
import { expect, test } from "./fixtures";

const de = deCatalog as typeof en;

const htmlLang = (browser: Parameters<typeof gotoApp>[0]) =>
  browser.evaluate(() => document.documentElement.lang);

test("Settings → Language switches in place, saves to the account and survives a reload", ({
  browser,
  library,
  screen,
}) =>
  runSpec(
    Effect.gen(function* () {
      const savedPreferences = () =>
        library.client.me().then(({ locale }) => ({ locale }));
      yield* gotoApp(browser, "/settings/appearance");
      const language = screen.getByRole("combobox", en.settings.language.label);
      yield* Effect.promise(() =>
        expect(language).toBeVisible({ timeout: 30_000 })
      );
      yield* Effect.promise(() => expect(language).toHaveText(/English/));

      yield* Effect.promise(() => language.press("Enter"));
      yield* Effect.promise(() =>
        expect(language).toHaveAttribute("aria-expanded", "true")
      );
      yield* Effect.promise(() => browser.keyboard.press("ArrowDown"));
      yield* Effect.promise(() => browser.keyboard.press("Escape"));
      yield* Effect.promise(() =>
        expect(language).toHaveAttribute("aria-expanded", "false")
      );
      yield* Effect.promise(() => expect(language).toBeFocused());
      yield* Effect.promise(() => expect(language).toHaveText(/English/));

      yield* Effect.promise(() => language.click());
      yield* Effect.promise(() =>
        screen.getByRole("option", "Deutsch", { exact: false }).click()
      );

      yield* Effect.promise(() =>
        expect(
          screen.getByText(de.settings.appearance.languageTitle, {
            exact: true,
          })
        ).toBeVisible()
      );
      yield* Effect.promise(() =>
        expect(screen.getByText(de.settings.language.changed)).toBeVisible()
      );
      yield* Effect.promise(() =>
        expect.poll(() => htmlLang(browser)).toBe("de")
      );
      yield* Effect.promise(() =>
        expect.poll(savedPreferences).toEqual({ locale: "de" })
      );

      yield* reloadApp(browser);
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("combobox", de.settings.language.label)
        ).toHaveText(/Deutsch/, { timeout: 30_000 })
      );
      yield* gotoApp(browser, "/");
      yield* Effect.promise(() =>
        expect(
          screen.getByRole(
            "combobox",
            de.lib.libraryViews.searchPlaceholders.all,
            {
              exact: false,
            }
          )
        ).toBeVisible({ timeout: 30_000 })
      );

      yield* gotoApp(browser, "/settings/appearance");
      const german = screen.getByRole("combobox", de.settings.language.label);
      yield* Effect.promise(() => german.click());
      yield* Effect.promise(() =>
        screen.getByRole("option", "English", { exact: false }).click()
      );
      yield* Effect.promise(() =>
        expect(
          screen.getByText(en.settings.appearance.languageTitle, {
            exact: true,
          })
        ).toBeVisible()
      );
      yield* Effect.promise(() =>
        expect.poll(() => htmlLang(browser)).toBe("en")
      );
      yield* Effect.promise(() =>
        expect.poll(savedPreferences).toEqual({ locale: "en" })
      );
    })
  ));

test("a language the account can't keep goes back, and a new one can be undone", ({
  browser,
  screen,
  webAccount: _signedIn,
}) =>
  runSpec(
    Effect.gen(function* () {
      const outage = yield* refuse(browser, "PATCH", "/v1/me");
      yield* gotoApp(browser, "/settings/appearance");
      const language = screen.getByRole("combobox", en.settings.language.label);
      const pickGerman = Effect.gen(function* () {
        yield* Effect.promise(() => language.click());
        yield* Effect.promise(() =>
          screen.getByRole("option", "Deutsch", { exact: false }).click()
        );
      });
      yield* pickGerman;
      yield* Effect.promise(() =>
        expect(
          screen.getByText(en.settings.language.changeFailed)
        ).toBeVisible()
      );
      yield* Effect.promise(() => expect(language).toHaveText(/English/));
      yield* Effect.promise(() =>
        expect.poll(() => htmlLang(browser)).toBe("en")
      );
      yield* outage.works;

      yield* pickGerman;
      yield* Effect.promise(() =>
        screen.getByRole("button", de.common.undo).click()
      );
      yield* Effect.promise(() => expect(language).toHaveText(/English/));
      yield* Effect.promise(() =>
        expect.poll(() => htmlLang(browser)).toBe("en")
      );
    })
  ));
