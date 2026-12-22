import { gotoApp } from "../helpers/app";
import type { Browser } from "../helpers/test";
import { describe } from "../helpers/test";
import { expect, test } from "./fixtures";

const tile = (browser: Browser, label: string) =>
  browser.locator(`[data-card-shell]:has([aria-label^="${label}"])`);

describe("Card tiles", () => {
  test("each card type has its own tile", async ({
    browser,
    webAccount: _signedIn,
  }) => {
    await gotoApp(browser, "/");

    const note = tile(browser, "Text: Welcome to Teak");
    await expect(
      note.getByText(
        "Welcome to Teak, a home for everything that inspires you",
        {
          exact: false,
        }
      )
    ).toBeVisible({ timeout: 30_000 });

    const quote = tile(
      browser,
      "Quote: Good design is as little design as possible."
    );
    await expect(
      quote.getByText("Good design is as little design as possible.", {
        exact: false,
      })
    ).toBeVisible();

    const audio = tile(browser, "Audio: Brand refresh voice memo.m4a");
    await expect(audio.getByText("0:17", { exact: true })).toBeVisible();
    await expect(
      audio.getByText("Brand refresh voice memo.m4a", { exact: true })
    ).toHaveCount(0);

    const pdf = tile(browser, "Document: Teak search cheat sheet.pdf");
    await expect(
      pdf.getByText("Teak search cheat sheet.pdf", { exact: true })
    ).toBeVisible();
    await expect(pdf.getByText("PDF", { exact: true })).toBeVisible();
    const link = tile(browser, "Link: Teak Apps");
    await expect(link.getByText("Teak Apps", { exact: true })).toBeVisible();

    await link.hover();
    for (const action of ["Open link", "More actions"]) {
      await expect(link.getByRole("button", action)).toBeVisible();
    }

    const more = link.getByRole("button", "More actions");
    await more.click();
    const menu = browser.locator('[role="menu"][aria-label="More actions"]');
    await expect(menu).toBeVisible();
    await expect(more).toHaveAttribute("aria-expanded", "true");
    await more.click();
    await expect(menu).toBeHidden();
    await expect(more).toHaveAttribute("aria-expanded", "false");
    await more.click();
    await expect(menu).toBeVisible();
    await browser.keyboard.press("Escape");
    await expect(more).toBeFocused();

    const swatch = browser.locator(
      '[data-card-shell]:has([aria-label="Palette: Sunset palette"]) [title="#FF6B6B"]'
    );
    const hexOpacity = () =>
      browser.evaluate(
        () =>
          getComputedStyle(
            document.querySelector(
              '[data-card-shell] [title="#FF6B6B"] span'
            ) as Element
          ).opacity
      );
    expect(await hexOpacity()).toBe("0");
    await swatch.hover();
    await expect.poll(hexOpacity).toBe("0.8");
  });
});
