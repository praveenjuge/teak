import { appHref, appPath, gotoApp } from "../helpers/app";
import { describe } from "../helpers/test";
import { expect, test } from "./fixtures";

describe("Pages that can't be shown", () => {
  test("an unknown URL shows Page not found with a way back to the cards", async ({
    browser,
    screen,
    webAccount: _signedIn,
  }) => {
    await gotoApp(browser, `/does-not-exist-${Date.now()}`);
    await expect(screen.getByRole("heading", "Page not found")).toBeVisible({
      timeout: 30_000,
    });
    await expect(browser).toHaveTitle("Page not found · Teak");
    await screen.getByRole("link", "Go to your cards").click();
    await expect(browser).toHaveURL(appPath("/"));
    await expect(
      screen.getByRole("textbox", "Markdown content", { visible: true })
    ).toBeVisible({ timeout: 30_000 });
  });

  test("a deep link to a card that doesn't exist says so and stays in the library", async ({
    browser,
    screen,
    library,
  }) => {
    // A real card's id, deleted for good, is one this vault never held again.
    const id = await library.create(`gone-${Date.now()}`);
    await library.client.cards.delete(id);
    await library.client.cards.delete(id, { permanent: true });

    await gotoApp(browser, `/?card=${id}`);
    await expect(screen.getByText("Card not found")).toBeVisible({
      timeout: 30_000,
    });
    await expect(browser).toHaveURL(appPath("/"));
    await expect(screen.getByRole("dialog")).toHaveCount(0);
    await expect(screen.getByRole("heading", "Everything")).toBeVisible();
  });

  test("a page whose files went with a deploy reloads into the new ones without an error", async ({
    browser,
    screen,
    webAccount: _signedIn,
  }) => {
    await browser.addInitScript(() => {
      const log = (entry: string) => {
        const seen = JSON.parse(sessionStorage.getItem("e2e:pages") ?? "[]");
        sessionStorage.setItem("e2e:pages", JSON.stringify([...seen, entry]));
      };
      log(`load ${location.pathname}`);
      new MutationObserver(() => {
        const alert = document.querySelector('[role="alert"]');
        if (alert && !document.documentElement.dataset.e2eAlert) {
          document.documentElement.dataset.e2eAlert = "1";
          log(`error ${alert.textContent}`);
        }
      }).observe(document, { childList: true, subtree: true });
    });
    await gotoApp(browser, "/settings");
    const asked = new Set<string>();
    await browser.route(/\/assets\/DataSettings-[^/]+\.js$/, (route) => {
      const first = !asked.has(route.request.url);
      asked.add(route.request.url);
      return first
        ? route.fulfill({ status: 404, body: "" })
        : route.continue();
    });

    await screen.getByRole("link", "Import & export").click();

    await expect(screen.getByRole("heading", "Import & export")).toBeVisible({
      timeout: 30_000,
    });
    // The frame's heading can be there before the page has reloaded.
    const pages = () =>
      browser.evaluate(() =>
        JSON.parse(sessionStorage.getItem("e2e:pages") ?? "[]")
      );
    await expect
      .poll(pages)
      .toEqual([
        `load ${appHref("/settings")}`,
        `load ${appHref("/settings/data")}`,
      ]);
  });
});
