import { gotoApp } from "../helpers/app";
import { expect, test } from "./fixtures";

test("editing a link validates its address and leaves the card open", async ({
  browser,
  screen,
  library,
}) => {
  const url = `https://example.com/edit-${Date.now()}`;
  const cardId = await library.create(url, { cardType: "link", url });
  await gotoApp(browser, `/?card=${cardId}`);
  const edit = screen.getByRole("button", /^Edit link/);
  await edit.click();
  const editor = screen.getByRole("dialog", "Edit link");
  const address = editor.getByLabel("Address");
  await expect(address).toBeFocused();
  await expect(address).toHaveValue(url);
  await address.fill("ftp://example.com");
  await address.press("Enter");
  await expect(editor.getByRole("alert")).toHaveText(
    "Use an http or https link."
  );
  await browser.keyboard.press("Escape");
  await expect(editor).toBeHidden();
  await expect(edit).toBeFocused();
  await edit.click();
  await expect(address).toHaveValue(url);
  const next = `${url}-changed`;
  await address.fill(next);
  await editor.getByRole("button", "Save").click();
  await expect(editor).toBeHidden();
  await expect(edit).toBeVisible();
  await expect
    .poll(async () => (await library.client.cards.get(cardId)).url)
    .toBe(next);
});

test("typing a link title and pressing Enter saves it and keeps the card open", async ({
  browser,
  screen,
  library,
}) => {
  const url = `https://example.com/title-${Date.now()}`;
  const id = await library.create(url, { cardType: "link", url });
  const newer = await library.create("Title neighbour");
  await gotoApp(browser, `/?card=${id}`);
  const dialog = screen.getByRole("dialog");
  const title = dialog.getByRole("textbox", "Title");
  await title.fill("");
  await browser.keyboard.type("Reading list");
  await expect(title).toHaveValue("Reading list");
  await title.press("Enter");
  await expect(title).not.toBeFocused();
  await expect(dialog).toBeVisible();
  await expect
    .poll(async () => (await library.client.cards.get(id)).metadataTitle)
    .toBe("Reading list");
  // The dialog still hears its keys.
  await expect(dialog.getByRole("button", "Previous card")).toBeEnabled();
  await browser.keyboard.press("ArrowLeft");
  await expect
    .poll(async () => new URL(await browser.url()).searchParams.get("card"))
    .toBe(newer);
});

test("Escape closes the card actions menu and restores focus to its trigger", async ({
  browser,
  screen,
  library,
}) => {
  const id = await library.create("Card menu focus");
  await gotoApp(browser, `/?card=${id}`);
  const dialog = screen.getByRole("dialog");
  const more = dialog.getByRole("button", "More actions");
  await more.focus();
  await more.press("Enter");
  const menu = screen.getByRole("menu");
  await expect(menu).toBeVisible();
  await browser.keyboard.press("ArrowDown");
  await browser.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(more).toBeFocused();
  await expect(dialog).toBeVisible();
});
