import type { Locator } from "../helpers/test";
import { DIALOG_EDITOR, getBlockEditor, goToEnd } from "./editor-library";
import { expect, generateTestContent, test } from "./fixtures";

const pill = (dialog: Locator, name: string) => dialog.getByRole("link", name);

test("[[ links a card: the pill follows a rename, opens the card, shows Missing card in Trash, and Linked from opens the note", async ({
  browser,
  screen,
  library,
}) => {
  const stamp = Date.now();
  const title = `Garden plan ${stamp}`;
  const targetId = await library.create(`${title}\n\nTomatoes by the fence.`);
  const noteId = await library.create(generateTestContent("Linking note"));

  const note = await library.open(noteId);
  await getBlockEditor(note);
  await goToEnd(browser, DIALOG_EDITOR);
  await browser.keyboard.type(` see [[${stamp}`);
  const menu = screen.getByRole("listbox", "Link a card");
  await expect(menu.getByRole("option", title)).toBeVisible({
    timeout: 15_000,
  });
  await browser.keyboard.press("Enter");
  await expect(pill(note, title)).toBeVisible();
  await expect
    .poll(() => library.read(noteId))
    .toContain(`[[${title}|teak:${targetId}]]`);

  await library.client.cards.update(targetId, {
    content: `${title} renamed\n\nTomatoes by the fence.`,
  });
  await expect(pill(note, `${title} renamed`)).toBeVisible();

  await pill(note, `${title} renamed`).click();
  const target = screen.getByRole("dialog");
  await expect(target.getByText("Tomatoes by the fence.")).toBeVisible();
  const linkedFrom = target.getByRole("region", "Linked from");
  await expect(
    linkedFrom.getByRole("button", ` see ${title} renamed`, { exact: false })
  ).toBeVisible();

  await linkedFrom.getByRole("button", /Linking note/).click();
  await expect(
    pill(screen.getByRole("dialog"), `${title} renamed`)
  ).toBeVisible();

  await library.client.cards.delete(targetId);
  await expect(
    screen.getByRole("dialog").getByText("Missing card")
  ).toBeVisible();

  // The note opened again still knows, with nothing new to read.
  await browser.keyboard.press("Escape");
  await expect(screen.getByRole("dialog")).toBeHidden();
  await browser.locator(`[data-card-id="${noteId}"]`).click();
  await expect(
    screen.getByRole("dialog").getByText("Missing card")
  ).toBeVisible();
});

test("[[ with no matching card: Enter types a new line and closes the list", async ({
  browser,
  screen,
  library,
}) => {
  const noteId = await library.create(generateTestContent("No match note"));
  const note = await library.open(noteId);
  await getBlockEditor(note);
  await goToEnd(browser, DIALOG_EDITOR);
  await browser.keyboard.type(" [[zzqx-nomatch");
  const menu = screen.getByRole("listbox", "Link a card");
  await expect(screen.getByText("No matching cards")).toBeVisible({
    timeout: 15_000,
  });
  await browser.keyboard.press("Enter");
  await expect(menu).toBeHidden();
  await browser.keyboard.type("next line");
  await expect
    .poll(() => library.read(noteId))
    .toMatch(/ \\?\[\\?\[zzqx-nomatch\n\nnext line$/);
});
