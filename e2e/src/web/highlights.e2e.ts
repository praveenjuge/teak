import { Effect } from "effect";
import type { Card } from "teak-sdk";
import { runSpec } from "../effect/suite";
import { gotoApp, reloadApp } from "../helpers/app";
import { seedScenario } from "../helpers/seed";
import { type Browser, describe, retry, type Screen } from "../helpers/test";
import { pressWhileComposing } from "../helpers/page-hooks";
import type { EditorLibrary } from "./editor-library";
import { expect, test } from "./fixtures";

const PASSAGE = "kept 31% more moisture in July";

interface Fixtures {
  browser: Browser;
  library: EditorLibrary;
  screen: Screen;
}

/** Opens the seeded research article on its Read tab. */
const openArticle = Effect.fnUntraced(function* (
  { browser, library, screen }: Fixtures,
  email: string
) {
  yield* seedScenario(email, "reader-mix");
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
  return research?.id ?? "";
});

/** Selects the passage, and says where its first word is on the screen. */
const findPassage = (browser: Browser, select: boolean) =>
  Effect.promise(() =>
    browser.evaluate(
      ([passage, selects]) => {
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
            if (selects) {
              range.setStart(node, at);
              range.setEnd(node, at + passage.length);
              const selection = window.getSelection();
              selection?.removeAllRanges();
              selection?.addRange(range);
            }
            return {
              x: rect.left + rect.width / 2,
              y: rect.top + rect.height / 2,
            };
          }
        }
        return null;
      },
      [PASSAGE, select] as const
    )
  );

const clickPassage = Effect.fnUntraced(function* (browser: Browser) {
  const point = yield* findPassage(browser, false);
  expect(point).not.toBeNull();
  yield* Effect.promise(() => browser.mouse.move(point?.x ?? 0, point?.y ?? 0));
  yield* Effect.promise(() => browser.mouse.down());
  yield* Effect.promise(() => browser.mouse.up());
});

describe("Highlighting a saved article", () => {
  test("selecting a sentence and pressing H highlights it; its note survives a reload", ({
    browser,
    library,
    screen,
    webAccount,
  }) =>
    runSpec(
      Effect.gen(function* () {
        const id = yield* openArticle({ browser, library, screen }, webAccount);
        expect(yield* findPassage(browser, true)).not.toBeNull();
        yield* Effect.promise(() =>
          expect(screen.getByRole("button", "Highlight")).toBeVisible()
        );

        yield* Effect.promise(() => browser.keyboard.press("h"));
        const panel = screen.getByRole("region", "Highlights · 1");
        yield* Effect.promise(() => expect(panel).toBeVisible());
        yield* Effect.promise(() =>
          expect(panel.getByText(PASSAGE)).toBeVisible()
        );

        yield* clickPassage(browser);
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
              library.client.highlights.list(id)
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

  test("Escape puts a selection away before the card, and a note saves with Ctrl+Enter and goes with its highlight", ({
    browser,
    library,
    screen,
    webAccount,
  }) =>
    runSpec(
      Effect.gen(function* () {
        const id = yield* openArticle({ browser, library, screen }, webAccount);
        const saved = () =>
          library.client.highlights
            .list(id)
            .then(({ items }) => items.map(({ note }) => note ?? ""));
        const highlight = screen.getByRole("button", "Highlight");
        const press = (key: string) =>
          Effect.promise(() => browser.keyboard.press(key));
        yield* findPassage(browser, true);
        yield* Effect.promise(() => expect(highlight).toBeVisible());
        yield* press("Escape");
        yield* Effect.promise(() => expect(highlight).toBeHidden());
        yield* Effect.promise(() =>
          expect(screen.getByRole("button", "Read")).toBeVisible()
        );

        yield* findPassage(browser, true);
        yield* Effect.promise(() => highlight.click());
        yield* Effect.promise(() => expect(highlight).toBeHidden());
        yield* Effect.promise(() => expect.poll(saved).toEqual([""]));

        yield* clickPassage(browser);
        const note = screen.getByRole("textbox", "Note on this highlight");
        yield* Effect.promise(() => note.fill("Kept by hand"));
        yield* pressWhileComposing(browser, "Enter", { ctrlKey: true });
        expect(yield* Effect.promise(saved)).toEqual([""]);
        yield* press("ControlOrMeta+Enter");
        yield* Effect.promise(() =>
          expect.poll(saved).toEqual(["Kept by hand"])
        );

        // The note stays open, so it can be written on or taken away.
        yield* Effect.promise(() =>
          screen.getByRole("button", "Remove highlight").click()
        );
        yield* Effect.promise(() => expect.poll(saved).toEqual([]));
        yield* Effect.promise(() => expect(note).toBeHidden());
      })
    ));
});
