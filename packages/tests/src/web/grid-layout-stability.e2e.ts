import { gotoApp } from "../helpers/app";
import { seedScenario } from "../helpers/seed";
import type { Browser } from "../helpers/test";
import { expect, test } from "./fixtures";

interface ShiftWindow {
  __gridShift: number;
}

// Only cards a person can see: a card hidden until it is placed must show.
const visibleCardCount = (browser: Browser) =>
  browser.evaluate(
    () =>
      [
        ...document.querySelectorAll("[data-slot='card-grid'] [data-card-id]"),
      ].filter((card) => getComputedStyle(card).visibility === "visible").length
  );

// Cards the grid has loaded. The grid only mounts cards near the screen, so
// this reads the layout's item count (minus the add form) instead of the DOM.
const loadedCardCount = (browser: Browser) =>
  browser.evaluate(() => {
    const layout = document.querySelector(
      "[data-slot='card-grid'] [data-slot='masonry-layout']"
    );
    const items = Number(layout?.getAttribute("data-item-count") ?? 0);
    return layout?.querySelector("[data-masonry-key='add-form']")
      ? items - 1
      : items;
  });

test("scrolling the library shows more cards without shifting the layout", async ({
  browser,
  screen,
  webAccount,
}) => {
  // The pack's first page, 200 cards: the grid loads at least 30 (the local
  // library may answer more at once) and more at each scroll to its end.
  await seedScenario(webAccount, "ordering");
  await browser.addInitScript(() => {
    const target = window as unknown as ShiftWindow;
    target.__gridShift = 0;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as unknown as {
        hadRecentInput: boolean;
        value: number;
      }[]) {
        if (!entry.hadRecentInput) {
          target.__gridShift += entry.value;
        }
      }
    }).observe({ buffered: true, type: "layout-shift" });
  });

  await gotoApp(browser, "/");
  await expect(screen.getByRole("heading", "Everything")).toBeVisible();
  await expect.poll(() => loadedCardCount(browser)).toBeGreaterThanOrEqual(30);
  await expect.poll(() => visibleCardCount(browser)).toBeGreaterThan(0);

  for (const shown of [60, 90]) {
    await browser.evaluate(() => {
      const cards = document.querySelectorAll(
        "[data-slot='card-grid'] [data-card-id]"
      );
      cards[cards.length - 1]?.scrollIntoView({ block: "end" });
      return cards.length;
    });
    await expect
      .poll(() => loadedCardCount(browser))
      .toBeGreaterThanOrEqual(shown);
    await expect.poll(() => visibleCardCount(browser)).toBeGreaterThan(0);
  }

  const shift = await browser.evaluate(
    () =>
      new Promise<number>((resolve) => {
        requestAnimationFrame(() =>
          requestAnimationFrame(() =>
            resolve((window as unknown as ShiftWindow).__gridShift)
          )
        );
      })
  );
  expect(shift).toBeLessThan(0.01);

  // Return to a distant tile by keyboard after its contents have left the viewport.
  const first = browser
    .locator("[data-slot='card-grid'] [data-card-id]")
    .first();
  await first.press("Enter");
  await expect(screen.getByRole("dialog")).toBeVisible();
  await browser.keyboard.press("Escape");
  await expect(screen.getByRole("dialog")).toBeHidden();
  await expect(first).toBeFocused();
  await expect
    .poll(() =>
      browser.evaluate(() => {
        const box = document
          .querySelector("[data-slot='card-grid'] [data-card-id]")
          ?.getBoundingClientRect();
        return Boolean(box && box.bottom > 0 && box.top < innerHeight);
      })
    )
    .toBe(true);
});
