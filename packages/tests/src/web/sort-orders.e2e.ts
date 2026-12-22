import { appPath, gotoApp } from "../helpers/app";
import { expect, test } from "./fixtures";

test("View sorts by title, last edit and last opened, by link and by menu", async ({
  browser,
  library,
  screen,
}) => {
  const ids: Record<string, string> = {};
  for (const name of ["banana", "cherry", "apple"]) {
    ids[name] = await library.create(`${name} sortcheck`);
  }
  await library.waitForProcessing(library.ids);
  const order = () =>
    browser.evaluate(() =>
      [...document.querySelectorAll("[data-card-id]")]
        .map((card) => /(\w+) sortcheck/.exec(card.textContent ?? "")?.[1])
        .filter(Boolean)
        .join(",")
    );

  await gotoApp(browser, "/");
  await expect.poll(order).toBe("apple,cherry,banana");
  await screen.getByRole("button", "View", { exact: false }).click();
  await screen.getByRole("menuitemradio", "Title A–Z").click();
  await expect.poll(order).toBe("apple,banana,cherry");

  await gotoApp(browser, "/?sort=title");
  await expect.poll(order).toBe("apple,banana,cherry");

  await library.client.cards.update(ids.banana as string, {
    notes: "Edited last",
  });
  await gotoApp(browser, "/?sort=updated");
  await expect.poll(order).toMatch(/^banana,/);

  await library.open(ids.cherry as string);
  await browser.goto(appPath("/?sort=opened"));
  await expect.poll(order).toMatch(/^cherry,/);
});
