import deCatalog from "../../../i18n/messages/de.json";
import en from "../../../i18n/messages/en.json";
import { gotoApp, reloadApp } from "../helpers/app";
import { expect, test } from "./fixtures";

const de = deCatalog as typeof en;

const htmlLang = (browser: Parameters<typeof gotoApp>[0]) =>
  browser.evaluate(() => document.documentElement.lang);

test("Settings → Language switches in place, saves to the account and survives a reload", async ({
  browser,
  library,
  screen,
}) => {
  const savedPreferences = () =>
    library.client.me().then(({ locale }) => ({ locale }));
  await gotoApp(browser, "/settings/appearance");
  const language = screen.getByRole("combobox", en.settings.language.label);
  await expect(language).toBeVisible({ timeout: 30_000 });
  await expect(language).toHaveText(/English/);

  await language.press("Enter");
  await expect(language).toHaveAttribute("aria-expanded", "true");
  await browser.keyboard.press("ArrowDown");
  await browser.keyboard.press("Escape");
  await expect(language).toHaveAttribute("aria-expanded", "false");
  await expect(language).toBeFocused();
  await expect(language).toHaveText(/English/);

  await language.click();
  await screen.getByRole("option", "Deutsch", { exact: false }).click();

  await expect(
    screen.getByText(de.settings.appearance.languageTitle, { exact: true })
  ).toBeVisible();
  await expect(screen.getByText(de.settings.language.changed)).toBeVisible();
  await expect.poll(() => htmlLang(browser)).toBe("de");
  await expect.poll(savedPreferences).toEqual({ locale: "de" });

  await reloadApp(browser);
  await expect(
    screen.getByRole("combobox", de.settings.language.label)
  ).toHaveText(/Deutsch/, { timeout: 30_000 });
  await gotoApp(browser, "/");
  await expect(
    screen.getByRole("combobox", de.lib.libraryViews.searchPlaceholders.all, {
      exact: false,
    })
  ).toBeVisible({ timeout: 30_000 });

  await gotoApp(browser, "/settings/appearance");
  const german = screen.getByRole("combobox", de.settings.language.label);
  await german.click();
  await screen.getByRole("option", "English", { exact: false }).click();
  await expect(
    screen.getByText(en.settings.appearance.languageTitle, { exact: true })
  ).toBeVisible();
  await expect.poll(() => htmlLang(browser)).toBe("en");
  await expect.poll(savedPreferences).toEqual({ locale: "en" });
});
