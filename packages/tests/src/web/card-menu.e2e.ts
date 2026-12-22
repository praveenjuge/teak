import { expect, generateTestContent, test } from "./fixtures";

test("a card's menu opens from More and Shift+F10, runs its letter shortcuts, and gives the focus back", async ({
  browser,
  screen,
  library,
}) => {
  const text = generateTestContent("Card menu");
  const id = await library.create(text);
  await browser.goto("/");
  const card = browser.locator(`[data-card-id="${id}"]`);
  const shell = browser.locator(
    `[data-card-shell]:has([data-card-id="${id}"])`
  );
  const more = shell.getByRole("button", "More actions");
  const menu = screen.getByRole("menu", "More actions");
  await expect(card).toBeVisible();

  await card.hover();
  await more.click();
  await expect(menu).toBeVisible();
  await expect(more).toHaveAttribute("aria-expanded", "true");
  await more.click();
  await expect(menu).toBeHidden();

  await more.click();
  await expect(menu).toBeVisible();
  await browser.keyboard.press("f");
  await expect(menu).toBeHidden();
  await expect(shell.getByRole("button", "Unfavorite")).toHaveAttribute(
    "aria-pressed",
    "true"
  );

  await card.focus();
  await browser.keyboard.press("Shift+F10");
  await expect(menu).toBeVisible();
  await browser.keyboard.press("Escape");
  await expect(card).toBeFocused();
  await expect(screen.getByRole("dialog")).toBeHidden();

  const favorite = shell.getByRole("button", "Unfavorite");
  await favorite.hover();
  await expect(
    browser.locator('[data-slot="tooltip-content"][data-open]')
  ).toContainText("F");
  await favorite.click();
  await expect(shell.getByRole("button", "Favorite")).toHaveAttribute(
    "aria-pressed",
    "false"
  );
});
