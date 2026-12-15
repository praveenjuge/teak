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
  browser.evaluate((isOnline: boolean) => {
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      get: () => isOnline,
    });
    window.dispatchEvent(new Event(isOnline ? "online" : "offline"));
    return null;
  }, online);

test("the offline notice shows while the connection is down and goes on reconnecting", async ({
  browser,
  screen,
  webAccount: _signedIn,
}) => {
  await gotoApp(browser, "/");
  await expect(composerOf(screen)).toBeVisible({ timeout: 30_000 });
  await expect(screen.getByText(OFFLINE_NOTICE)).toHaveCount(0);

  await setOnline(browser, false);
  await expect(screen.getByText(OFFLINE_NOTICE)).toBeVisible();
  // It stays for as long as the browser is offline, across pages.
  await screen
    .getByRole("navigation", "Menu")
    .getByRole("link", "Favorites")
    .click();
  await expect(browser).toHaveURL(appPath("/favorites"));
  await expect(screen.getByText(OFFLINE_NOTICE)).toBeVisible();

  await setOnline(browser, true);
  await expect(screen.getByText(OFFLINE_NOTICE)).toHaveCount(0);
});
