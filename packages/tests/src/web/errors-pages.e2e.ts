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
});
