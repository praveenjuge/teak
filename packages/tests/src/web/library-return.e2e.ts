import { gotoApp } from "../helpers/app";
import { seedScenario } from "../helpers/seed";
import { expect, generateTestContent, test } from "./fixtures";

const sleep = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

test("a card brought back from Archive or Trash shows in Everything", async ({
  browser,
  screen,
  library,
}) => {
  const text = generateTestContent("Brought back");
  const id = await library.create(text);
  const card = browser.locator(`main [data-card-id="${id}"]`);
  await browser.route(`**/v1/cards/${id}?**`, async (route) => {
    await sleep(1000);
    await route.continue();
  });
  const everything = screen.getByRole("link", "Everything");
  await gotoApp(browser, "/");
  await expect(card).toBeVisible();

  for (const { away, back, page } of [
    { away: "Archive", back: "Unarchive", page: "Archive" },
    { away: "Move to Trash", back: "Restore", page: "Trash" },
  ]) {
    await card.secondaryTap();
    await screen.getByRole("menuitem", away, { exact: false }).click();
    await expect(card).toBeHidden();
    await screen.getByRole("link", page).click();
    await expect(card).toBeVisible();
    await card.secondaryTap();
    await screen.getByRole("menuitem", back, { exact: false }).click();
    await expect(card).toBeHidden();
    // The live echo of the change, held back above, comes in between.
    await sleep(2000);
    await everything.click();
    await expect(card).toBeVisible();
  }
});

test("Back returns to the same place far down the library", async ({
  browser,
  webAccount,
}) => {
  await seedScenario(webAccount, "ordering");
  await gotoApp(browser, "/");
  await expect(browser.locator("main [data-card-id]").first()).toBeVisible();
  const scrollY = () => browser.evaluate(() => Math.round(window.scrollY));
  // The page grows as its end comes near.
  const down = async () => {
    await browser.evaluate(() => {
      window.scrollTo(0, document.documentElement.scrollHeight);
      return null;
    });
    return scrollY();
  };
  await expect.poll(down, { timeout: 30_000 }).toBeGreaterThan(3000);
  await browser.evaluate(() => {
    window.scrollBy(0, -400);
    return null;
  });
  await sleep(500);
  const place = await scrollY();
  const cards = () =>
    browser.evaluate(() =>
      [...document.querySelectorAll("main [data-card-id]")]
        .filter((element) => {
          const { bottom, top } = element.getBoundingClientRect();
          return top >= 0 && bottom <= window.innerHeight;
        })
        .map((element) => element.getAttribute("data-card-id"))
        .join()
    );
  const shown = await cards();
  expect(shown).not.toBe("");

  await browser.evaluate(() => {
    document.querySelector<HTMLAnchorElement>('a[href$="/favorites"]')?.click();
    return null;
  });
  await expect.poll(() => browser.url()).toContain("/favorites");
  await expect.poll(scrollY).toBe(0);
  await browser.back();
  await expect.poll(cards).toBe(shown);
  expect(await scrollY()).toBe(place);
});
