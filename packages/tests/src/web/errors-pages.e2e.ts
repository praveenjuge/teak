import { api } from "@teak/shared/appApi";
import { gotoApp } from "../helpers/app";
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
    await expect(browser).toHaveURL("/");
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
    await library.client.mutation(api.cards.permanentDeleteCard, { id });
    library.ids.splice(library.ids.indexOf(id), 1);

    await gotoApp(browser, `/?card=${id}`);
    await expect(screen.getByText("Card not found")).toBeVisible({
      timeout: 30_000,
    });
    await expect(browser).toHaveURL("/");
    await expect(screen.getByRole("dialog")).toHaveCount(0);
    await expect(screen.getByRole("heading", "Everything")).toBeVisible();
  });

  test("a page whose files went with a deploy reloads into the new ones without an error", async ({
    browser,
    screen,
    webAccount: _signedIn,
  }) => {
    // Each page load, and every error screen it shows, as the tab sees them.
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
    // Import & export's code-split files, a component and its error screen,
    // are gone the first time they're asked for, as after a deploy; the
    // reloaded page gets them.
    const asked = new Set<string>();
    await browser.route(/\/assets\/data-[^/]+\.js$/, (route) => {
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
    expect(
      JSON.parse(
        (await browser.evaluate(() => sessionStorage.getItem("e2e:pages"))) ??
          "[]"
      )
    ).toEqual(["load /settings", "load /settings/data"]);
  });
});
