import { Effect } from "effect";
import type { Card } from "teak-sdk";
import { runSpec } from "../effect/suite";
import { gotoApp, reloadApp } from "../helpers/app";
import { seedScenario } from "../helpers/seed";
import { describe, retry } from "../helpers/test";
import { expect, test } from "./fixtures";

const PASSAGE = "kept 31% more moisture in July";

describe("Highlighting a saved article", () => {
  test("selecting a sentence and pressing H highlights it; its note survives a reload", ({
    browser,
    library,
    screen,
    webAccount,
  }) =>
    runSpec(
      Effect.gen(function* () {
        yield* seedScenario(webAccount, "reader-mix");
        let research: Card | undefined;
        yield* retry(
          Effect.gen(function* () {
            const cards = (yield* Effect.promise(() =>
              library.client.cards.list({ limit: 100 })
            )).items;
            const seeded = cards.find((item) =>
              item.url?.startsWith("https://example.com/reader/research")
            );
            expect(seeded?.id).toBeTruthy();
            research = yield* Effect.promise(() =>
              library.client.cards.get(seeded?.id ?? "")
            );
            expect(research.article).toBeTruthy();
          }),
          { timeout: 60_000 }
        );

        yield* gotoApp(browser, `/?card=${research?.id}`);
        yield* Effect.promise(() =>
          expect(screen.getByRole("button", "Read")).toHaveAttribute(
            "aria-pressed",
            "true",
            { timeout: 15_000 }
          )
        );
        yield* Effect.promise(() =>
          expect(screen.getByText(PASSAGE, { exact: false })).toBeVisible({
            timeout: 15_000,
          })
        );

        const selected = yield* Effect.promise(() =>
          browser.evaluate((passage) => {
            const body = document.querySelector("[data-article-body]");
            const walker = document.createTreeWalker(
              body as Node,
              NodeFilter.SHOW_TEXT
            );
            for (let node = walker.nextNode(); node; node = walker.nextNode()) {
              const at = (node as Text).data.indexOf(passage);
              if (at >= 0) {
                const range = document.createRange();
                range.setStart(node, at);
                range.setEnd(node, at + passage.length);
                const selection = window.getSelection();
                selection?.removeAllRanges();
                selection?.addRange(range);
                return true;
              }
            }
            return false;
          }, PASSAGE)
        );
        expect(selected).toBe(true);
        yield* Effect.promise(() =>
          expect(screen.getByRole("button", "Highlight")).toBeVisible()
        );

        yield* Effect.promise(() => browser.keyboard.press("h"));
        const panel = screen.getByRole("region", "Highlights · 1");
        yield* Effect.promise(() => expect(panel).toBeVisible());
        yield* Effect.promise(() =>
          expect(panel.getByText(PASSAGE)).toBeVisible()
        );

        const point = yield* Effect.promise(() =>
          browser.evaluate((passage) => {
            const body = document.querySelector("[data-article-body]");
            const walker = document.createTreeWalker(
              body as Node,
              NodeFilter.SHOW_TEXT
            );
            for (let node = walker.nextNode(); node; node = walker.nextNode()) {
              const at = (node as Text).data.indexOf(passage);
              if (at >= 0) {
                const range = document.createRange();
                range.setStart(node, at + 2);
                range.setEnd(node, at + 3);
                const rect = range.getBoundingClientRect();
                return {
                  x: rect.left + rect.width / 2,
                  y: rect.top + rect.height / 2,
                };
              }
            }
            return null;
          }, PASSAGE)
        );
        expect(point).not.toBeNull();
        yield* Effect.promise(() =>
          browser.mouse.move(point?.x ?? 0, point?.y ?? 0)
        );
        yield* Effect.promise(() => browser.mouse.down());
        yield* Effect.promise(() => browser.mouse.up());
        const note = screen.getByRole("textbox", "Note on this highlight");
        yield* Effect.promise(() => expect(note).toBeVisible());
        yield* Effect.promise(() => note.fill("Worth trying in the dry plot"));
        yield* Effect.promise(() => browser.keyboard.press("Tab"));
        yield* Effect.promise(() => browser.keyboard.press("Escape"));
        yield* Effect.promise(() =>
          expect(panel.getByText("Worth trying in the dry plot")).toBeVisible()
        );

        // The panel shows the note as soon as it's sent; a reload before the
        // save lands would cancel it.
        yield* retry(
          Effect.gen(function* () {
            const list = yield* Effect.promise(() =>
              library.client.highlights.list(research?.id ?? "")
            );
            expect(list.items.map((item) => item.note)).toEqual([
              "Worth trying in the dry plot",
            ]);
          })
        );

        yield* reloadApp(browser);
        const reloaded = screen.getByRole("region", "Highlights · 1");
        yield* Effect.promise(() =>
          expect(reloaded).toBeVisible({ timeout: 15_000 })
        );
        yield* Effect.promise(() =>
          expect(
            reloaded.getByText("Worth trying in the dry plot")
          ).toBeVisible()
        );
      })
    ));
});
