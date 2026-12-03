import { gotoApp } from "../helpers/app";
import { seedScenario } from "../helpers/seed";
import type { Browser } from "../helpers/test";
import { expect, test } from "./fixtures";

interface ShiftWindow {
  __gridShift: number;
}

const cardCount = (browser: Browser) =>
  browser.evaluate(
    () =>
      document.querySelectorAll("[data-slot='card-grid'] [data-card-id]").length
  );

test("scrolling the library shows more cards without shifting the layout", async ({
  browser,
  screen,
  webAccount,
}) => {
  // 200 cards, so the grid shows 30 and adds 30 more at each scroll to its end.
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
  await expect.poll(() => cardCount(browser)).toBe(30);

  for (const shown of [60, 90]) {
    // Scrolling isn't input, so a card that jumps here counts as a shift.
    await browser.evaluate(() => {
      const cards = document.querySelectorAll(
        "[data-slot='card-grid'] [data-card-id]"
      );
      cards[cards.length - 1]?.scrollIntoView({ block: "end" });
      return cards.length;
    });
    await expect.poll(() => cardCount(browser)).toBeGreaterThanOrEqual(shown);
  }

  // Layout-shift entries are delivered after the frame that caused them.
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
});
