import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { noteEditor } from "../helpers/app";
import { blockAndRecordRequests } from "../helpers/page-hooks";
import { describe } from "../helpers/test";
import { NOTE_EDITOR, pasteMarkdown } from "./editor-library";
import { expect, generateTestContent, test } from "./fixtures";

describe("Markdown editor: links, paste and themes", () => {
  test("pasted HTML and unsafe links remain inert", ({ browser, library }) =>
    runSpec(
      Effect.gen(function* () {
        const id = yield* library.create(generateTestContent("Safe paste"));
        yield* library.edit(id);
        const blocks = noteEditor(browser);
        const requests = yield* blockAndRecordRequests(
          browser,
          /private\.example/
        );
        const unsafe =
          '<img src="https://private.example/image.png" onerror="window.__editorInjected=true">[link](javascript:alert(1))';
        yield* pasteMarkdown(browser, NOTE_EDITOR, unsafe, unsafe);
        yield* Effect.promise(() => expect(blocks).toContainText(unsafe));
        yield* Effect.promise(() =>
          expect(
            browser.locator(
              `${NOTE_EDITOR} img, ${NOTE_EDITOR} script, ${NOTE_EDITOR} a[href^='javascript:']`
            )
          ).toHaveCount(0)
        );
        expect(
          yield* Effect.promise(() =>
            browser.evaluate(() => "__editorInjected" in window)
          )
        ).toBe(false);
        expect(requests).toEqual([]);
      })
    ));

  test("formatting controls work in dark mode at a narrow width", ({
    app,
    browser,
    screen,
    library,
  }) =>
    runSpec(
      Effect.gen(function* () {
        yield* Effect.promise(() =>
          browser.setViewport({ width: 390, height: 844 })
        );
        const id = yield* library.create(generateTestContent("Formatting"));
        yield* library.edit(id);
        yield* Effect.promise(() =>
          browser.evaluate(() => {
            document.documentElement.classList.add("dark");
            return null;
          })
        );
        const blocks = noteEditor(browser);
        yield* Effect.promise(() => blocks.press("ControlOrMeta+a"));
        yield* Effect.promise(() => screen.getByRole("button", "Bold").click());
        yield* Effect.promise(() =>
          expect(browser.locator(`${NOTE_EDITOR} strong`)).toBeVisible()
        );
        yield* Effect.promise(() => blocks.press("ControlOrMeta+Enter"));
        yield* Effect.promise(() =>
          expect.poll(() => runSpec(library.read(id))).toMatch(/^\*\*.*\*\*$/)
        );
        expect(
          yield* Effect.promise(() =>
            browser.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth
            )
          )
        ).toBe(true);
        yield* Effect.promise(() => app.screenshot("narrow-dark-editor"));
      })
    ));
});
