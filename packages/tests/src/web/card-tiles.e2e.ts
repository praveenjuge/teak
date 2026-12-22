import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { gotoApp } from "../helpers/app";
import type { Browser } from "../helpers/test";
import { describe } from "../helpers/test";
import { expect, test } from "./fixtures";

const tile = (browser: Browser, label: string) =>
  browser.locator(`[data-card-shell]:has([aria-label^="${label}"])`);

describe("Card tiles", () => {
  test("each card type has its own tile", ({
    browser,
    webAccount: _signedIn,
  }) =>
    runSpec(
      Effect.gen(function* () {
        yield* gotoApp(browser, "/");

        const note = tile(browser, "Text: Welcome to Teak");
        yield* Effect.promise(() =>
          expect(
            note.getByText(
              "Welcome to Teak, a home for everything that inspires you",
              {
                exact: false,
              }
            )
          ).toBeVisible({ timeout: 30_000 })
        );

        const quote = tile(
          browser,
          "Quote: Good design is as little design as possible."
        );
        yield* Effect.promise(() =>
          expect(
            quote.getByText("Good design is as little design as possible.", {
              exact: false,
            })
          ).toBeVisible()
        );

        const audio = tile(browser, "Audio: Brand refresh voice memo.m4a");
        yield* Effect.promise(() =>
          expect(audio.getByText("0:17", { exact: true })).toBeVisible()
        );
        yield* Effect.promise(() =>
          expect(
            audio.getByText("Brand refresh voice memo.m4a", { exact: true })
          ).toHaveCount(0)
        );

        const pdf = tile(browser, "Document: Teak search cheat sheet.pdf");
        yield* Effect.promise(() =>
          expect(
            pdf.getByText("Teak search cheat sheet.pdf", { exact: true })
          ).toBeVisible()
        );
        yield* Effect.promise(() =>
          expect(pdf.getByText("PDF", { exact: true })).toBeVisible()
        );
        const link = tile(browser, "Link: Teak Apps");
        yield* Effect.promise(() =>
          expect(link.getByText("Teak Apps", { exact: true })).toBeVisible()
        );

        yield* Effect.promise(() => link.hover());
        for (const action of ["Open link", "More actions"]) {
          yield* Effect.promise(() =>
            expect(link.getByRole("button", action)).toBeVisible()
          );
        }

        const more = link.getByRole("button", "More actions");
        yield* Effect.promise(() => more.click());
        const menu = browser.locator(
          '[role="menu"][aria-label="More actions"]'
        );
        yield* Effect.promise(() => expect(menu).toBeVisible());
        yield* Effect.promise(() =>
          expect(more).toHaveAttribute("aria-expanded", "true")
        );
        yield* Effect.promise(() => more.click());
        yield* Effect.promise(() => expect(menu).toBeHidden());
        yield* Effect.promise(() =>
          expect(more).toHaveAttribute("aria-expanded", "false")
        );
        yield* Effect.promise(() => more.click());
        yield* Effect.promise(() => expect(menu).toBeVisible());
        yield* Effect.promise(() => browser.keyboard.press("Escape"));
        yield* Effect.promise(() => expect(more).toBeFocused());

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
        expect(yield* Effect.promise(() => hexOpacity())).toBe("0");
        yield* Effect.promise(() => swatch.hover());
        yield* Effect.promise(() => expect.poll(hexOpacity).toBe("0.8"));
      })
    ));
});
