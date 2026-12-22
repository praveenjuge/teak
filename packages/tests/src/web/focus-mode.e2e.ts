import { getBlockEditor, goToEnd } from "./editor-library";
import { expect, generateTestContent, test } from "./fixtures";

const FOCUS_EDITOR =
  '[data-focus-editor] [role="textbox"][aria-label="Markdown content"]';

const wordCount = (text: string) => `${text.trim().split(/\s+/).length} words`;

test("Focus on an existing note: write, leave with Esc, and the edit saves", async ({
  browser,
  screen,
  library,
}) => {
  const marker = generateTestContent("Focus note");
  const id = await library.create(marker);
  const cardDialog = await library.open(id);

  await browser.keyboard.press("ControlOrMeta+e");
  const focus = screen.getByRole("dialog", "Focus");
  await expect(focus).toBeVisible();
  await expect(focus.getByText(wordCount(marker))).toBeVisible();
  const focusEditor = await getBlockEditor(focus);
  await goToEnd(browser, FOCUS_EDITOR);
  await focusEditor.pressSequentially(" written in focus");

  await browser.keyboard.press("Escape");
  await expect(focus).toBeHidden();
  await expect(cardDialog).toBeVisible();
  await expect(cardDialog.getByRole("textbox", "Markdown content")).toHaveText(
    `${marker} written in focus`
  );
  await expect(cardDialog).toBeFocused();
  await expect.poll(() => library.read(id)).toBe(`${marker} written in focus`);

  await cardDialog.getByRole("button", "Focus").click();
  await expect(focus).toBeVisible();
  await goToEnd(browser, FOCUS_EDITOR);
  await (await getBlockEditor(focus)).pressSequentially(" again");
  await expect(
    focus.getByText(wordCount(`${marker} written in focus again`))
  ).toBeVisible();
  await focus.getByRole("button", "Save", { exact: false }).click();
  await expect
    .poll(() => library.read(id))
    .toBe(`${marker} written in focus again`);

  await goToEnd(browser, FOCUS_EDITOR);
  await browser.keyboard.press("Shift+ArrowLeft");
  await browser.keyboard.press("ControlOrMeta+k");
  await expect(screen.getByRole("textbox", "Link URL")).toBeVisible();
  await browser.keyboard.press("Escape");
  await expect(screen.getByRole("textbox", "Link URL")).toBeHidden();
  await expect(focus).toBeVisible();

  await goToEnd(browser, FOCUS_EDITOR);
  await browser.keyboard.press("Enter");
  await browser.keyboard.type("/");
  const slashMenu = screen.getByRole("listbox", "Formatting commands");
  await expect(slashMenu).toBeVisible();
  await browser.keyboard.press("Escape");
  await expect(slashMenu).toBeHidden();
  await expect(focus).toBeVisible();

  await (await getBlockEditor(focus)).focus();
  await browser.keyboard.press("ControlOrMeta+e");
  await expect(focus).toBeHidden();
  await expect(cardDialog).toBeVisible();
});

test("the composer's Focus is the same Focus, and Save creates the card", async ({
  browser,
  screen,
  library,
}) => {
  const marker = generateTestContent("Focus composer");
  const composer = screen.getByRole("group", "Markdown content editor");
  const listCards = async () =>
    (await library.client.cards.list({ include: "content" })).items;
  const before = new Set((await listCards()).map((card) => card.id));
  const blocks = await getBlockEditor(composer);
  await blocks.fill(marker);
  await expect(screen.getByRole("button", "Focus")).toBeVisible();

  await blocks.press("ControlOrMeta+e");
  const focus = screen.getByRole("dialog", "Focus");
  await expect(focus).toBeVisible();
  await goToEnd(browser, FOCUS_EDITOR);
  await (await getBlockEditor(focus)).pressSequentially(" finished");
  await expect(focus.getByText(wordCount(`${marker} finished`))).toBeVisible();

  await focus.getByRole("button", "Save", { exact: false }).click();
  await expect(focus).toBeHidden();
  await expect(
    screen.getByRole("main").getByText(`${marker} finished`, { exact: false })
  ).toBeVisible({ timeout: 30_000 });
  const created = async () =>
    (await listCards()).filter((card) => !before.has(card.id));
  await expect
    .poll(async () => (await created()).map((card) => card.content))
    .toEqual([`${marker} finished`]);
});

test("a button's name and shortcut show on hover until it's pressed", async ({
  browser,
  screen,
  library,
}) => {
  const id = await library.create(generateTestContent("Focus tooltip"));
  const cardDialog = await library.open(id);
  const button = cardDialog.getByRole("button", "Focus");
  const tooltip = browser.locator(
    '[data-slot="tooltip-content"][data-open]:has-text("Focus")'
  );

  await button.hover();
  await expect(tooltip).toBeVisible();
  await button.click();
  await expect(tooltip).toBeHidden();
  await expect(screen.getByRole("dialog", "Focus")).toBeVisible();
});
