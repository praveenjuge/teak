import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { noteEditor, noteWindow } from "../helpers/app";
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

  test("the formatting bar stays with the text it is for as the note scrolls", ({
    browser,
    library,
  }) =>
    runSpec(
      Effect.gen(function* () {
        const id = yield* library.create(
          Array.from({ length: 80 }, (_, line) => `Line ${line}`).join("\n\n")
        );
        yield* library.edit(id);
        const line = noteWindow(browser).getByText("Line 20", { exact: true });
        yield* Effect.promise(() => line.dblclick());
        const gap = () =>
          browser.evaluate(() => {
            const bar = document
              .querySelector("[data-note-window] .teak-editor-formatting")
              ?.getBoundingClientRect();
            const text = getSelection()?.getRangeAt(0).getBoundingClientRect();
            return bar && text ? Math.round(text.top - bar.bottom) : null;
          });
        yield* Effect.promise(() => expect.poll(gap).toBe(8));
        yield* Effect.promise(() =>
          browser.evaluate(() => {
            document.querySelector(".note-window-page")?.scrollBy(0, -150);
            return null;
          })
        );
        yield* Effect.promise(() => expect.poll(gap).toBe(8));
      })
    ));
});
