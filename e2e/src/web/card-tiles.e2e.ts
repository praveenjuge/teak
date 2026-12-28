import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { answer } from "../helpers/answers";
import { gotoApp } from "../helpers/app";
import type { Browser } from "../helpers/test";
import { describe } from "../helpers/test";
import { expect, test } from "./fixtures";

const tile = (browser: Browser, label: string) =>
  browser.locator(`[data-card-shell]:has([aria-label^="${label}"])`);

/** The words on the page that aren't 13px, by their size. */
const otherSizes = (browser: Browser) =>
  Effect.promise(() =>
    browser.evaluate(() => {
      const found: Record<string, string[]> = {};
      let right = 0;
      for (const element of document.body.querySelectorAll("*")) {
        const words =
          element instanceof HTMLInputElement
            ? element.value || element.placeholder
            : [...element.childNodes]
                .filter((node) => node.nodeType === Node.TEXT_NODE)
                .map((node) => node.textContent?.trim())
                .join("");
        const { height, width } = element.getBoundingClientRect();
        // Words only a screen reader says stand in a box of one pixel.
        const seen = width > 1 && height > 1 && element.checkVisibility();
        if (words && seen) {
          const { fontSize } = getComputedStyle(element);
          if (fontSize === "13px") {
            right += 1;
          } else {
            found[fontSize] = [...(found[fontSize] ?? []), words];
          }
        }
      }
      if (right === 0) {
        found["13px"] = ["No words at all"];
      }
      return found;
    })
  );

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

  test("every word in the sidebar, the search and the grid is the same size", ({
    browser,
    library,
    screen,
    webAccount: _signedIn,
  }) =>
    runSpec(
      Effect.gen(function* () {
        const sourceUrl = "https://example.com/page";
        for (const content of [
          "Short note",
          "# A heading\n\nWords under it.",
          "- [ ] Oat milk\n- [x] Lemons",
          "A long note that runs on past the eighty letters a short one may have, so it is set as a paragraph.",
        ]) {
          yield* library.create(content, { sourceUrl });
        }
        yield* library.create("Less, but better.", {
          cardType: "quote",
          sourceUrl,
        });
        // What the local stack's links don't have: a price, a missing picture
        // and the passage a search found. The page keeps its own copy of the
        // library from this feed, and shows it from the next list on.
        yield* answer(browser, "GET", "/v1/cards/changes*", (body) => ({
          ...body,
          items: (body.items as { type: string }[]).map((card) =>
            card.type === "link"
              ? {
                  ...card,
                  highlightMatch: {
                    field: "quote",
                    highlightId: "highlight",
                    matchEnd: 8,
                    matchStart: 4,
                    text: "The word it found",
                  },
                  linkPreviewImageUrl: null,
                  linkPrice: { amount: 12, currency: "USD" },
                  screenshotUrl: null,
                }
              : card
          ),
        }));
        yield* gotoApp(browser, "/favorites");
        yield* Effect.promise(() =>
          screen.getByRole("link", "Everything").click()
        );

        const grid = browser.locator('[data-slot="card-grid"]');
        for (const text of ["Oat milk", "Less, but better.", "0:17", "PDF"]) {
          yield* Effect.promise(() =>
            expect(grid.getByText(text, { exact: true }).first()).toBeVisible({
              timeout: 30_000,
            })
          );
        }
        for (const text of ["example.com", "$12", "The word it found"]) {
          yield* Effect.promise(() =>
            expect(grid.getByText(text, { exact: false }).first()).toBeVisible()
          );
        }

        expect(yield* otherSizes(browser)).toEqual({});

        const view = screen.getByRole("button", "View");
        yield* Effect.promise(() => view.click());
        yield* Effect.promise(() =>
          expect(screen.getByRole("menu")).toBeVisible()
        );
        expect(yield* otherSizes(browser)).toEqual({});
        yield* Effect.promise(() => browser.keyboard.press("Escape"));

        const search = screen.getByRole("combobox", "Search everything");
        yield* Effect.promise(() => search.fill("tag:"));
        yield* Effect.promise(() =>
          expect(screen.getByRole("listbox")).toBeVisible()
        );
        expect(yield* otherSizes(browser)).toEqual({});

        yield* gotoApp(browser, "/?q=type%3Aimage%20nothing-has-this");
        yield* Effect.promise(() =>
          expect(
            screen.getByText("Or remove a filter", { exact: false })
          ).toBeVisible()
        );
        expect(yield* otherSizes(browser)).toEqual({});

        yield* Effect.promise(() => browser.keyboard.press("ControlOrMeta+k"));
        yield* Effect.promise(() =>
          expect(screen.getByRole("dialog")).toBeVisible()
        );
        expect(yield* otherSizes(browser)).toEqual({});
      })
    ));
});
