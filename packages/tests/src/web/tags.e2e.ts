import { gotoApp } from "../helpers/app";
import { expect, test } from "./fixtures";

const ALPHA = "Tagged alpha card";
const BETA = "Tagged beta card";
const GAMMA = "Tagged gamma card";

test("open a tag's cards, then rename, merge and delete it everywhere", async ({
  browser,
  screen,
  library,
}) => {
  const create = async (content: string, tags: string[]) =>
    await library.create(content, { tags });
  const alpha = await create(ALPHA, ["Design", "web"]);
  await create(BETA, ["design"]);
  const gamma = await create(GAMMA, ["web"]);
  const tagsOf = async (id: string) =>
    (await library.client.cards.get(id)).tags;

  await gotoApp(browser, "/");
  await screen.getByRole("link", "Tags").click();
  await expect(browser).toHaveURL(/\/tags$/);
  await expect(screen.getByRole("link", "Tags")).toHaveAttribute(
    "aria-current",
    "page"
  );
  const tagRow = (name: string) =>
    screen.getByRole("link", `${name} `, { exact: false });
  const design = tagRow("design");
  await expect(design).toBeVisible({ timeout: 60_000 });
  await expect(tagRow("web")).toBeVisible();

  await screen.getByRole("searchbox", "Find a tag").fill("WE");
  await expect(tagRow("web")).toBeVisible();
  await expect(design).not.toBeVisible();
  await screen.getByRole("searchbox", "Find a tag").fill("");

  await design.click();
  await expect(browser).toHaveURL(/\/\?tag=design$/);
  await expect(
    screen.getByRole("button", "Remove tag filter design")
  ).toBeVisible();
  await expect(screen.getByText(ALPHA)).toBeVisible();
  await expect(screen.getByText(BETA)).toBeVisible();
  await expect(screen.getByText(GAMMA)).not.toBeVisible();

  await screen.getByRole("link", "Tags").click();
  await screen.getByRole("button", "More for design").click();
  await screen.getByRole("menuitem", "Rename…").click();
  const rename = screen.getByRole("dialog", "Rename tag");
  await rename.getByLabel("New name").fill("Design Systems");
  await rename.getByRole("button", "Rename").click();
  await expect(
    screen.getByText("Renamed “design” to “Design Systems”", { exact: true })
  ).toBeVisible({ timeout: 30_000 });
  await expect(tagRow("design systems")).toBeVisible();
  await expect(
    screen.getByText("Design Systems", { exact: true })
  ).toBeVisible();
  expect(await tagsOf(alpha)).toEqual(["Design Systems", "web"]);

  await screen.getByRole("button", "More for web").click();
  await screen.getByRole("menuitem", "Merge into…").click();
  const merge = screen.getByRole("dialog", "Merge “web” into…");
  await merge.getByRole("option", "design systems", { exact: false }).click();
  await merge.getByRole("button", "Merge into “Design Systems”").click();
  await expect(
    screen.getByText("Merged “web” into “Design Systems”", { exact: true })
  ).toBeVisible({ timeout: 30_000 });
  expect(await tagsOf(alpha)).toEqual(["Design Systems"]);
  expect(await tagsOf(gamma)).toEqual(["Design Systems"]);

  await screen.getByRole("button", "More for Design Systems").click();
  await screen.getByRole("menuitem", "Delete…").click();
  await screen
    .getByRole("dialog", "Delete “Design Systems”?")
    .getByRole("button", "Delete tag")
    .click();
  await expect(
    screen.getByText("Deleted “design systems”", { exact: false })
  ).toBeVisible({ timeout: 30_000 });
  await expect(
    screen.getByRole("button", "More for Design Systems")
  ).not.toBeVisible();
  expect(await tagsOf(alpha)).toEqual([]);
});

test("a long tag truncates on a phone instead of widening the page", async ({
  browser,
  screen,
  library,
}) => {
  const longTag = "W".repeat(64);
  await library.create("Card with a long tag", { tags: [longTag] });

  await browser.setViewport({ width: 320, height: 640 });
  await gotoApp(browser, "/tags");
  await expect(
    screen.getByRole("link", `${longTag.toLowerCase()} `, { exact: false })
  ).toBeVisible({ timeout: 60_000 });
  expect(
    await browser.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth
    )
  ).toBe(true);
});

test("bulk tags apply only after confirming the selection", async ({
  browser,
  screen,
  library,
}) => {
  const marker = `batchtag${Date.now().toString(36)}`;
  const first = await library.create(`${marker} alpha`);
  const second = await library.create(`${marker} beta`);
  await gotoApp(browser, `/?q=${marker}`);
  await screen.getByText(`${marker} alpha`, { exact: false }).secondaryTap();
  await screen.getByRole("menuitem", "Select", { exact: false }).click();
  await screen.getByText(`${marker} beta`, { exact: false }).click();
  const open = async () => {
    await screen.getByRole("button", "More actions").click();
    await screen.getByRole("menuitem", "Add tags…", { exact: false }).click();
  };
  await open();
  const dialog = screen.getByRole("dialog", "Add tags to 2 cards");
  const input = dialog.getByRole("textbox");
  await input.fill("discard");
  await dialog.getByRole("button", "Cancel").click();
  await expect(dialog).toBeHidden();
  await open();
  await expect(input).toHaveValue("");
  await input.fill("summer, winter");
  await dialog.getByRole("button", "Add tags").click();
  for (const id of [first, second]) {
    await expect
      .poll(async () => (await library.client.cards.get(id)).tags)
      .toEqual(["summer", "winter"]);
  }
});
