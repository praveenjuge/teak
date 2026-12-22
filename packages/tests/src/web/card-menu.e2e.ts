import { gotoApp } from "../helpers/app";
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

test("an open card's More menu sits under its button the first time it opens", async ({
  browser,
  screen,
  library,
}) => {
  const id = await library.create("#E63946 #F1FAEE", { cardType: "palette" });
  await gotoApp(browser, `/?card=${id}`);
  const more = screen
    .getByRole("dialog", "Palette")
    .getByRole("button", "More actions");
  await expect(more).toBeVisible();

  // The button's tooltip redraws it, which once cost the menu its button and
  // left it in the corner of the window.
  await more.click();
  await expect(screen.getByRole("menuitem", "Move to Trash")).toBeVisible();
  await expect(more).toHaveAttribute("aria-expanded", "true");
  const gap = await browser.evaluate(() => {
    const box = (selector: string) =>
      document.querySelector(selector)?.getBoundingClientRect();
    const button = box('[role="dialog"] [data-slot="dropdown-menu-trigger"]');
    const menu = box('[role="menu"][data-open]');
    return button && menu
      ? {
          below: Math.round(menu.top - button.bottom),
          right: Math.round(menu.right - button.right),
        }
      : null;
  });
  expect(gap).toEqual({ below: 4, right: 0 });
});

test("a card's buttons stay in reach as its details scroll, and its keys work after they go", async ({
  browser,
  screen,
  library,
}) => {
  const id = await library.create(generateTestContent("Pinned buttons"), {
    notes: "A long line of notes.\n".repeat(60),
  });
  // Short enough that the details scroll past the buttons with the notes alone,
  // before the card has a summary or tags.
  await browser.setViewport({ height: 420, width: 1280 });
  await gotoApp(browser, `/?card=${id}`);
  const dialog = screen.getByRole("dialog");
  const pinned = browser.locator('[data-testid="pinned-card-actions"]');
  const scrollDetails = (top: number) =>
    browser.evaluate((to) => {
      document
        .querySelector('[role="dialog"] aside')
        ?.scrollTo({ behavior: "instant", top: to });
      return to;
    }, top);
  await expect(dialog.getByRole("button", "Favorite")).toBeVisible();
  await expect(pinned).toBeHidden();

  await expect(dialog.getByRole("textbox", "Notes")).toHaveValue(
    /A long line of notes/u
  );
  await scrollDetails(10_000);
  const favorite = pinned.getByRole("button", "Favorite");
  await expect(favorite).toBeVisible();
  // `click` first scrolls to where a sticky button would be without sticking,
  // which at times is the top of the details.
  const at = await favorite.boundingBox();
  await browser.mouse.move(
    (at?.x ?? 0) + (at?.width ?? 0) / 2,
    (at?.y ?? 0) + (at?.height ?? 0) / 2
  );
  await browser.mouse.down();
  await browser.mouse.up();
  await expect(pinned.getByRole("button", "Unfavorite")).toBeFocused();

  await scrollDetails(0);
  await expect(pinned).toBeHidden();
  await browser.keyboard.press("f");
  await expect(dialog.getByRole("button", "Favorite")).toHaveAttribute(
    "aria-pressed",
    "false"
  );
});
