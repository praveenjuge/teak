import { Effect } from "effect";
import { Marked } from "marked";
import { runSpec } from "../effect/suite";
import { reloadApp } from "../helpers/app";
import { blockAndRecordRequests } from "../helpers/page-hooks";
import { describe } from "../helpers/test";
import {
  COMPOSER_EDITOR,
  DIALOG_EDITOR,
  getBlockEditor,
  goToEnd,
  pasteMarkdown,
} from "./editor-library";
import { expect, generateTestContent, test } from "./fixtures";

describe(
  "Markdown editor: blocks and literal text",
  {
    trace: "on",
    video: "retain-on-failure",
  },
  () => {
    test("creates, saves, and reopens every supported Markdown block", ({
      app,
      browser,
      screen,
      library,
    }) =>
      runSpec(
        Effect.gen(function* () {
          const marker = generateTestContent("Editor blocks");
          const markdown = `# ${marker}\n\n## Section\n\n### Detail\n\n**Bold** *italic* ~~strike~~ \`inline\`\n\n[Link](https://example.com)\n\n- Parent\n  - Child\n\n3. Third\n4. Fourth\n\n- [ ] Pending\n- [x] Done\n\n> Quote\n\n\`\`\`ts\nconst value = 1;\n\`\`\`\n\n---`;
          const composer = screen.getByRole("group", "Markdown content editor");
          yield* pasteMarkdown(browser, COMPOSER_EDITOR, markdown);
          yield* getBlockEditor(composer);
          yield* Effect.promise(() =>
            expect(
              composer.getByRole("heading", marker, { exact: false })
            ).toBeVisible()
          );
          yield* Effect.promise(() =>
            expect(composer.getByRole("checkbox")).toHaveCount(2)
          );
          yield* Effect.promise(() =>
            screen.getByRole("button", "Save").click()
          );
          yield* Effect.promise(() =>
            expect(
              screen.getByRole("main").getByText(marker, { exact: false })
            ).toBeVisible()
          );
          yield* Effect.promise(() =>
            expect
              .poll(() =>
                runSpec(
                  Effect.promise(() =>
                    library.client.cards.list({ include: "content" })
                  ).pipe(
                    Effect.map((value) =>
                      value.items.some((card) => card.content?.includes(marker))
                    )
                  )
                )
              )
              .toBe(true)
          );
          const created = (yield* Effect.promise(() =>
            library.client.cards.list({ include: "content" })
          )).items.find((card) => card.content?.includes(marker));
          if (!created) {
            return yield* Effect.die(
              new Error("Created note was not persisted")
            );
          }
          library.ids.push(created.id ?? "");
          const renderer = new Marked({ gfm: true });
          expect(renderer.parse(yield* library.read(created.id ?? ""))).toBe(
            renderer.parse(markdown)
          );
          yield* reloadApp(browser);
          const dialog = yield* library.open(library.ids[0]!);
          yield* Effect.promise(() =>
            expect(
              dialog.getByRole("heading", marker, { exact: false })
            ).toBeVisible()
          );
          yield* Effect.promise(() => app.screenshot("supported-blocks"));
        })
      ));

    test("a URL typed in the composer saves as a link to that exact URL", ({
      screen,
      library,
    }) =>
      runSpec(
        Effect.gen(function* () {
          const run = `run=${Date.now()}`;
          const url = `https://example.com/wiki/Tectona_grandis?${run}&lang=en`;
          const composer = screen.getByRole("group", "Markdown content editor");
          yield* getBlockEditor(composer).pipe(
            Effect.flatMap((value) => Effect.promise(() => value.fill(url)))
          );
          yield* Effect.promise(() =>
            screen.getByRole("button", "Save").click()
          );
          const findCreated = () =>
            Effect.promise(() =>
              library.client.cards.list({ include: "content" })
            ).pipe(
              Effect.map((value) =>
                value.items.find((card) => card.content?.includes(run))
              )
            );
          yield* Effect.promise(() =>
            expect
              .poll(() =>
                runSpec(
                  findCreated().pipe(Effect.map((value) => Boolean(value)))
                )
              )
              .toBe(true)
          );
          const created = yield* findCreated();
          if (!created) {
            return yield* Effect.die(
              new Error("Created link was not persisted")
            );
          }
          expect(created).toMatchObject({ type: "link", url, content: url });
        })
      ));

    test("a URL pasted in the composer saves as a link", ({
      browser,
      screen,
      library,
    }) =>
      runSpec(
        Effect.gen(function* () {
          const run = `run=${Date.now()}`;
          const url = `https://example.com/posts/teak-notes.html?${run}`;
          yield* pasteMarkdown(browser, COMPOSER_EDITOR, url);
          yield* Effect.promise(() =>
            screen.getByRole("button", "Save").click()
          );
          const findCreated = () =>
            Effect.promise(() =>
              library.client.cards.list({ include: "content" })
            ).pipe(
              Effect.map((value) =>
                value.items.find((card) => card.content?.includes(run))
              )
            );
          yield* Effect.promise(() =>
            expect
              .poll(() =>
                runSpec(
                  findCreated().pipe(Effect.map((value) => Boolean(value)))
                )
              )
              .toBe(true)
          );
          const created = yield* findCreated();
          if (!created) {
            return yield* Effect.die(
              new Error("Created link was not persisted")
            );
          }
          expect(created).toMatchObject({ type: "link", url, content: url });
        })
      ));

    test("opening and selecting never rewrites an unchanged note", ({
      browser,
      library,
    }) =>
      runSpec(
        Effect.gen(function* () {
          const original = `## ${generateTestContent("Exact source")}\r\n\r\n__Bold__  \r\nNext\r\n\r\n* One\r\n* Two\r\n`;
          const id = yield* library.create(original);
          const stored = yield* library.read(id);
          const dialog = yield* library.open(id);
          const blocks = yield* getBlockEditor(dialog);
          yield* Effect.promise(() => blocks.click());
          yield* Effect.promise(() => blocks.press("ControlOrMeta+a"));
          yield* Effect.promise(() =>
            expect(dialog.getByText("Unsaved changes")).toHaveCount(0)
          );
          yield* Effect.promise(() => browser.keyboard.press("Escape"));
          expect(yield* library.read(id)).toBe(stored);
        })
      ));

    test("edits existing Markdown and preserves untouched nested content", ({
      browser,
      library,
    }) =>
      runSpec(
        Effect.gen(function* () {
          const original = `# ${generateTestContent("Existing")}\n\n- Parent\n  - Child\n\n\`\`\`ts\nconst code = '<script>';\n\`\`\`\n\nLast`;
          const id = yield* library.create(original);
          const dialog = yield* library.open(id);
          const blocks = yield* getBlockEditor(dialog);
          yield* goToEnd(browser, DIALOG_EDITOR);
          yield* Effect.promise(() => blocks.pressSequentially(" edited"));
          yield* Effect.promise(() => blocks.press("ControlOrMeta+Enter"));
          yield* Effect.promise(() =>
            expect
              .poll(() => runSpec(library.read(id)))
              .toBe(`${original} edited`)
          );
        })
      ));

    test("unsupported Markdown stays editable as literal text without a mode switch", ({
      browser,
      library,
    }) =>
      runSpec(
        Effect.gen(function* () {
          const source = `---\ntitle: ${generateTestContent("Source")}\n---\n\n![Private](https://private.example/image.png)\n\n[label][ref]\n\n[ref]: https://example.com`;
          const requests = yield* blockAndRecordRequests(
            browser,
            /private\.example/
          );
          const id = yield* library.create(source);
          const dialog = yield* library.open(id);
          const input = yield* getBlockEditor(dialog);
          yield* Effect.promise(() => expect(input).toHaveText(source));
          yield* Effect.promise(() =>
            expect(
              browser.locator(
                '[role="dialog"] main textarea, [role="dialog"] img, [role="dialog"] script'
              )
            ).toHaveCount(0)
          );
          yield* Effect.promise(() =>
            expect(
              dialog.getByRole("button", /Markdown source|block editor/)
            ).toHaveCount(0)
          );
          yield* goToEnd(browser, DIALOG_EDITOR);
          yield* Effect.promise(() => input.press("Enter"));
          yield* Effect.promise(() => input.press("Enter"));
          yield* Effect.promise(() => input.pressSequentially("Edited"));
          yield* Effect.promise(() => input.press("ControlOrMeta+Enter"));
          yield* Effect.promise(() =>
            expect
              .poll(() => runSpec(library.read(id)))
              .toBe(`${source}\n\nEdited`)
          );
          expect(requests).toEqual([]);
        })
      ));

    test("literal notes preserve pasted URLs, HTML, and line breaks", ({
      browser,
      library,
    }) =>
      runSpec(
        Effect.gen(function* () {
          const id = yield* library.create(
            "---\ntitle: Literal note\n---\n\nBody"
          );
          const dialog = yield* library.open(id);
          const blocks = yield* getBlockEditor(dialog);
          yield* Effect.promise(() => blocks.press("ControlOrMeta+a"));
          yield* pasteMarkdown(browser, DIALOG_EDITOR, "https://example.com");
          yield* Effect.promise(() =>
            expect(blocks).toHaveText("https://example.com")
          );
          yield* Effect.promise(() =>
            expect(blocks.getByRole("link")).toHaveCount(0)
          );
          yield* goToEnd(browser, DIALOG_EDITOR);
          yield* Effect.promise(() => blocks.press("Enter"));
          const html =
            '<img src="https://private.example/image.png" onerror="alert(1)">';
          yield* pasteMarkdown(browser, DIALOG_EDITOR, html);
          yield* Effect.promise(() =>
            expect(
              browser.locator(`${DIALOG_EDITOR} img, ${DIALOG_EDITOR} script`)
            ).toHaveCount(0)
          );
          yield* Effect.promise(() => blocks.press("ControlOrMeta+Enter"));
          yield* Effect.promise(() =>
            expect
              .poll(() => runSpec(library.read(id)))
              .toBe(`https://example.com\n${html}`)
          );
        })
      ));

    test("aligned tables remain editable as literal Markdown without table controls", ({
      browser,
      library,
    }) =>
      runSpec(
        Effect.gen(function* () {
          const original =
            "| Name | State |\n| :--- | ---: |\n| Alpha | Ready |";
          const id = yield* library.create(original);
          const dialog = yield* library.open(id);
          const editor = yield* getBlockEditor(dialog);
          yield* Effect.promise(() => expect(editor).toHaveText(original));
          yield* Effect.promise(() =>
            expect(dialog.getByRole("table")).toHaveCount(0)
          );
          yield* Effect.promise(() =>
            expect(dialog.getByRole("button", "Add row")).toHaveCount(0)
          );
          yield* goToEnd(browser, DIALOG_EDITOR);
          yield* Effect.promise(() => editor.pressSequentially(" edited"));
          yield* Effect.promise(() =>
            expect(editor).toHaveText(`${original} edited`)
          );
          yield* Effect.promise(() => editor.press("ControlOrMeta+Enter"));
          yield* Effect.promise(() =>
            expect
              .poll(() => runSpec(library.read(id)))
              .toBe(`${original} edited`)
          );
          yield* Effect.promise(() =>
            expect(dialog.getByText("Saved", { exact: true })).toBeVisible()
          );
          yield* library
            .open(id)
            .pipe(Effect.flatMap((value) => getBlockEditor(value)))
            .pipe(
              Effect.flatMap((value) =>
                Effect.promise(() =>
                  expect(value).toHaveText(`${original} edited`)
                )
              )
            );
        })
      ));
  }
);
