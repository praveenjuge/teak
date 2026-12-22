import { gotoApp, reloadApp } from "../helpers/app";
import { expect, test } from "./fixtures";

const run = Date.now();
const FIRST = `Pinboard first ${run}`;
const SECOND = `Pinboard second ${run}`;
const THIRD = `Pinboard third ${run}`;

test("cards pin to a row above Everything, reorder, and leave it when archived", async ({
  browser,
  screen,
  library,
}) => {
  const ids: Record<string, string> = {};
  for (const content of [FIRST, SECOND, THIRD]) {
    ids[content] = await library.create(content);
  }
  const pinnedOrder = async () =>
    (await library.client.cards.pinned()).items.map((card) => card.content);
  const card = (title: string) =>
    screen.getByRole("button", `Text: ${title}`, { exact: false });
  const strip = screen.getByRole("region", "Pinned");
  const press = (key: string) => browser.keyboard.press(key);

  await gotoApp(browser, "/");
  await expect(card(FIRST)).toBeVisible({ timeout: 30_000 });
  await expect(strip).toBeHidden();

  await card(FIRST).focus();
  await press("Shift+F10");
  await expect(
    screen.getByRole("menuitem", "Pin to top", { exact: false })
  ).toBeVisible();
  await press("Escape");
  await expect(card(FIRST)).toBeFocused();
  await press("p");
  await expect(strip.getByRole("button", `Text: ${FIRST}`)).toBeVisible();
  await expect(card(FIRST)).toHaveCount(1);
  await expect.poll(pinnedOrder).toEqual([FIRST]);

  await card(SECOND).secondaryTap();
  await screen.getByRole("menuitem", "Pin to top", { exact: false }).click();
  await expect.poll(pinnedOrder).toEqual([SECOND, FIRST]);

  await strip.getByRole("button", `Text: ${SECOND}`).focus();
  await press("Alt+ArrowRight");
  await expect(strip.getByText("Moved to position 2 of 2.")).toBeAttached();
  await expect(strip.getByRole("button", `Text: ${SECOND}`)).toBeFocused();
  await expect.poll(pinnedOrder).toEqual([FIRST, SECOND]);
  await reloadApp(browser);
  await expect(strip.getByRole("button", `Text: ${SECOND}`)).toBeVisible({
    timeout: 30_000,
  });
  expect(await pinnedOrder()).toEqual([FIRST, SECOND]);

  // Drag tracking loads when idle.
  await expect(
    browser.locator("[data-pinned-strip][data-sortable]")
  ).toBeAttached({ timeout: 30_000 });
  const centre = (title: string) =>
    browser.evaluate((text: string) => {
      const item = [
        ...document.querySelectorAll("[data-pinned-strip] li"),
      ].find((li) => li.textContent?.includes(text));
      const rect = item?.getBoundingClientRect();
      return rect
        ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
        : null;
    }, title);
  const from = await centre(SECOND);
  const to = await centre(FIRST);
  expect(from && to).toBeTruthy();
  await browser.mouse.move(from?.x ?? 0, from?.y ?? 0);
  await browser.mouse.down();
  await browser.mouse.move((to?.x ?? 0) - 12, to?.y ?? 0);
  await press("Escape");
  await browser.mouse.up();
  await expect(strip.getByRole("button", `Text: ${SECOND}`)).toBeVisible();
  expect(await pinnedOrder()).toEqual([FIRST, SECOND]);

  await browser.mouse.move(from?.x ?? 0, from?.y ?? 0);
  await browser.mouse.down();
  for (const step of [1, 2, 3, 4, 5]) {
    const x = (from?.x ?? 0) + (((to?.x ?? 0) - (from?.x ?? 0)) * step) / 5;
    await browser.mouse.move(x, from?.y ?? 0);
  }
  await browser.mouse.up();
  await expect.poll(pinnedOrder).toEqual([SECOND, FIRST]);

  const search = screen.getByRole("combobox");
  await search.fill(`is:pinned ${run}`);
  await search.press("Enter");
  await expect(strip).toBeHidden();
  await expect(card(FIRST)).toBeVisible({ timeout: 30_000 });
  await expect(card(SECOND)).toBeVisible();
  await expect(card(THIRD)).toBeHidden();

  await gotoApp(browser, "/");
  // A key pressed before the page is live goes nowhere.
  await expect(
    browser.locator("[data-pinned-strip][data-sortable]")
  ).toBeAttached({ timeout: 30_000 });
  await strip.getByRole("button", `Text: ${FIRST}`).focus();
  await press("e");
  await expect.poll(pinnedOrder).toEqual([SECOND]);
  await gotoApp(browser, "/archive");
  await card(FIRST).secondaryTap();
  await expect(
    screen.getByRole("menuitem", "Select", { exact: false })
  ).toBeVisible();
  await expect(
    screen.getByRole("menuitem", "Pin to top", { exact: false })
  ).toHaveCount(0);
});

test("a card unpinned while open stays on the page and takes the focus back", async ({
  browser,
  screen,
  library,
}) => {
  const title = `Pinboard open ${run}`;
  const id = await library.create(title);
  await library.create(`Pinboard newer ${run}`);
  await library.waitForProcessing(library.ids);
  const strip = screen.getByRole("region", "Pinned");
  const card = screen.getByRole("button", `Text: ${title}`, { exact: false });
  const toggleAndClose = async (action: string) => {
    await browser.keyboard.press("Enter");
    const dialog = screen.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", "More actions").click();
    await screen.getByRole("menuitem", action, { exact: false }).click();
    await expect(screen.getByRole("menu")).toBeHidden();
    await browser.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(card).toBeFocused();
  };

  // The list as the server would send it again never comes, so the card is
  // where it belongs without it.
  await gotoApp(browser, "/");
  await expect(card).toBeVisible({ timeout: 30_000 });
  await browser.route(/\/v1\/library\/cards/u, () => new Promise(() => null));
  await card.focus();
  await toggleAndClose("Pin to top");
  await expect(strip.getByRole("button", `Text: ${title}`)).toBeFocused();
  await toggleAndClose("Unpin");
  await expect(strip).toBeHidden();
  await expect
    .poll(async () => (await library.client.cards.get(id)).isPinned)
    .toBe(false);

  // From the row itself, with the key and from the card's own menu.
  for (const unpin of [
    () => browser.keyboard.press("p"),
    async () => {
      await browser.keyboard.press("Shift+F10");
      await screen.getByRole("menuitem", "Unpin", { exact: false }).click();
    },
  ]) {
    await toggleAndClose("Pin to top");
    await expect(strip.getByRole("button", `Text: ${title}`)).toBeFocused();
    await unpin();
    await expect(strip).toBeHidden();
    await expect(card).toBeFocused();
  }
});

test("a 13th pin is refused with a message", async ({
  browser,
  screen,
  library,
}) => {
  await library.createMany(
    Array.from({ length: 13 }, (_, index) => ({
      cardType: "text" as const,
      content: `Pin cap ${run} ${index}`,
    }))
  );
  // Card processing writes each new card after creation; pinning before it
  // settles loses the optimistic-concurrency retry.
  await library.waitForProcessing(library.ids);
  for (const id of library.ids.slice(0, 12)) {
    await library.client.cards.setPinned(id, true);
  }
  await gotoApp(browser, "/");
  const extra = screen.getByRole("button", `Text: Pin cap ${run} 12`, {
    exact: false,
  });
  await expect(extra).toBeVisible({ timeout: 30_000 });
  await extra.focus();
  await browser.keyboard.press("p");
  await expect(
    screen.getByText("You can pin up to 12 cards. Unpin one first.")
  ).toBeVisible();
  expect((await library.client.cards.pinned()).items).toHaveLength(12);
});
