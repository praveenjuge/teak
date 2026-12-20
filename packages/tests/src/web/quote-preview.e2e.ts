import { gotoApp } from "../helpers/app";
import { expect, test } from "./fixtures";

test("an editable quote saves its text when closed", async ({
  browser,
  library,
  screen,
}) => {
  const id = await library.create("Keep a field journal", {
    cardType: "quote",
  });
  await gotoApp(browser, `/?card=${id}`);
  const dialog = screen.getByRole("dialog", "Quote");
  const quote = dialog.getByRole("textbox", "Quote");
  await expect(quote).toHaveValue("Keep a field journal");
  await quote.fill("Keep a field journal & sketchbook");
  await browser.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect
    .poll(() => library.read(id))
    .toBe("Keep a field journal & sketchbook");
});
