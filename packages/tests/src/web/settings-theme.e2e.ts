import { gotoApp, reloadApp } from "../helpers/app";
import type { Browser } from "../helpers/test";
import { expect, test } from "./fixtures";

const documentTheme = (browser: Browser) =>
  browser.evaluate(() => ({
    dark: document.documentElement.classList.contains("dark"),
    scheme: document.documentElement.style.colorScheme,
  }));

test("a theme picked in Appearance stays after a reload and on every page", async ({
  browser,
  screen,
  webAccount: _signedIn,
}) => {
  await gotoApp(browser, "/settings/appearance");
  const theme = screen.getByRole("group", "Theme");
  const dark = theme.getByRole("button", "Use dark theme");
  await expect(
    theme.getByRole("button", "Use system theme", { pressed: true })
  ).toBeVisible({ timeout: 30_000 });

  await dark.click();
  await expect(dark).toHaveAttribute("aria-pressed", "true");
  await expect
    .poll(() => documentTheme(browser))
    .toEqual({ dark: true, scheme: "dark" });

  await reloadApp(browser);
  await expect(
    screen.getByRole("group", "Theme").getByRole("button", "Use dark theme")
  ).toHaveAttribute("aria-pressed", "true", { timeout: 30_000 });
  expect(await documentTheme(browser)).toEqual({ dark: true, scheme: "dark" });

  // The not-found page follows the chosen theme too.
  await gotoApp(browser, `/no-such-page-${Date.now()}`);
  await expect(screen.getByRole("heading", "Page not found")).toBeVisible({
    timeout: 30_000,
  });
  expect(await documentTheme(browser)).toEqual({ dark: true, scheme: "dark" });

  await gotoApp(browser, "/settings/appearance");
  const light = screen
    .getByRole("group", "Theme")
    .getByRole("button", "Use light theme");
  await light.click();
  await expect(light).toHaveAttribute("aria-pressed", "true");
  await expect
    .poll(() => documentTheme(browser))
    .toEqual({ dark: false, scheme: "light" });
});
