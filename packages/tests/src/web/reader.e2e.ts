import type { Card } from "teak-sdk";
import { gotoApp } from "../helpers/app";
import { seedScenario } from "../helpers/seed";
import { describe, retry } from "../helpers/test";
import { expect, test } from "./fixtures";

const LONG_READ = "The patient garden: a long read";

describe("Reading a saved article", () => {
  test("opens on Read, R switches to Preview and back, and the reader shows the article", async ({
    browser,
    library,
    screen,
    webAccount,
  }) => {
    await seedScenario(webAccount, "reader-mix");
    // The Markdown is written right after the cards; wait for the article.
    let longRead: Card | undefined;
    await retry(
      async () => {
        const cards = (await library.client.cards.list({ limit: 100 })).items;
        const seeded = cards.find((item) =>
          item.url?.startsWith("https://example.com/reader/long-form")
        );
        expect(seeded?.id).toBeTruthy();
        // A link's article shows once its saved copy is read; only a single
        // card's answer carries it.
        longRead = await library.client.cards.get(seeded?.id ?? "");
        expect(longRead.article).toBeTruthy();
      },
      { timeout: 60_000 }
    );

    await gotoApp(browser, `/?card=${longRead?.id}`);
    const read = screen.getByRole("button", "Read");
    const preview = screen.getByRole("button", "Preview");
    await expect(read).toHaveAttribute("aria-pressed", "true", {
      timeout: 15_000,
    });
    // The dialog's own title is a hidden heading with the same name, so the
    // reader's heading is looked for inside the article.
    const reader = screen.getByRole("article");
    await expect(reader.getByRole("heading", LONG_READ)).toBeVisible({
      timeout: 15_000,
    });
    await expect(reader.getByText("Planting calendar")).toBeVisible();
    await expect(reader.getByRole("cell", "Tomato")).toBeVisible();
    await expect(
      screen.getByRole("link", "Open original ↗", { exact: false })
    ).toBeVisible();

    await browser.keyboard.press("r");
    await expect(preview).toHaveAttribute("aria-pressed", "true");
    await expect(screen.getByText("Planting calendar")).toBeHidden();

    await browser.keyboard.press("r");
    await expect(read).toHaveAttribute("aria-pressed", "true");
    await expect(reader.getByRole("heading", LONG_READ)).toBeVisible();
  });
});
