import { Effect } from "effect";
import type { Card } from "teak-sdk";
import { runSpec } from "../effect/suite";
import { gotoApp } from "../helpers/app";
import { seedScenario } from "../helpers/seed";
import { describe, pageIdle, retry } from "../helpers/test";
import { expect, test } from "./fixtures";

const LONG_READ = "The patient garden: a long read";

describe("Reading a saved article", () => {
  test("opens on Read, R switches to Preview and back, and the reader shows the article", ({
    browser,
    library,
    screen,
    webAccount,
  }) =>
    runSpec(
      Effect.gen(function* () {
        yield* seedScenario(webAccount, "reader-mix");
        let longRead: Card | undefined;
        yield* retry(
          Effect.gen(function* () {
            const cards = (yield* Effect.promise(() =>
              library.client.cards.list({ limit: 100 })
            )).items;
            const seeded = cards.find((item) =>
              item.url?.startsWith("https://example.com/reader/long-form")
            );
            expect(seeded?.id).toBeTruthy();
            longRead = yield* Effect.promise(() =>
              library.client.cards.get(seeded?.id ?? "")
            );
            expect(longRead.article).toBeTruthy();
          }),
          { timeout: 60_000 }
        );

        yield* gotoApp(browser, `/?card=${longRead?.id}`);
        const read = screen.getByRole("button", "Read");
        const preview = screen.getByRole("button", "Preview");
        yield* Effect.promise(() =>
          expect(read).toHaveAttribute("aria-pressed", "true", {
            timeout: 15_000,
          })
        );
        const reader = screen.getByRole("article");
        yield* Effect.promise(() =>
          expect(reader.getByRole("heading", LONG_READ)).toBeVisible({
            timeout: 15_000,
          })
        );
        yield* Effect.promise(() =>
          expect(reader.getByText("Planting calendar")).toBeVisible()
        );
        yield* Effect.promise(() =>
          expect(reader.getByRole("cell", "Tomato")).toBeVisible()
        );
        yield* Effect.promise(() =>
          expect(
            screen.getByRole("link", "Open original ↗", { exact: false })
          ).toBeVisible()
        );

        const scrolled = () =>
          browser.evaluate(
            () =>
              document.querySelector("[data-card-scroller]")?.scrollTop ?? -1
          );
        // Where the heading stands on screen: images above it change the
        // scroll offset as they load, not the line being read.
        const headingTop = () =>
          browser.evaluate(() =>
            Math.round(
              [...document.querySelectorAll("article h2")]
                .find((heading) => heading.textContent === "Planting calendar")
                ?.getBoundingClientRect().top ?? -1
            )
          );
        yield* Effect.promise(() =>
          reader.getByText("Planting calendar").hover()
        );
        yield* Effect.promise(() => expect.poll(scrolled).toBeGreaterThan(0));
        yield* Effect.promise(() =>
          expect
            .poll(() =>
              browser.evaluate(() =>
                [...document.querySelectorAll("article img")].some(
                  (image) => image instanceof HTMLImageElement && image.complete
                )
              )
            )
            .toBe(true)
        );
        const place = yield* Effect.promise(() => headingTop());
        const offPlace = () =>
          headingTop().then((top) => Math.abs(top - place));
        yield* Effect.promise(() => browser.keyboard.press("r"));
        yield* Effect.promise(() =>
          expect(preview).toHaveAttribute("aria-pressed", "true")
        );
        yield* Effect.promise(() =>
          expect(screen.getByText("Planting calendar")).toBeHidden()
        );

        // The article comes back before its images do: until then each is a square.
        yield* Effect.promise(() =>
          browser.evaluate(() => {
            const style = document.createElement("style");
            style.id = "unloaded-images";
            style.textContent =
              "article img { aspect-ratio: 1 !important; height: auto !important; }";
            document.head.append(style);
            return null;
          })
        );
        yield* Effect.promise(() => browser.keyboard.press("r"));
        yield* Effect.promise(() =>
          expect(read).toHaveAttribute("aria-pressed", "true")
        );
        yield* Effect.promise(() =>
          expect(reader.getByRole("heading", LONG_READ)).toBeVisible()
        );
        // Each view comes back where it was left.
        yield* Effect.promise(() =>
          expect.poll(offPlace).toBeLessThanOrEqual(2)
        );
        yield* Effect.promise(() =>
          browser.evaluate(() => {
            document.getElementById("unloaded-images")?.remove();
            return null;
          })
        );
        yield* pageIdle(browser);
        yield* Effect.promise(() =>
          expect.poll(offPlace).toBeLessThanOrEqual(2)
        );
      })
    ));
});
