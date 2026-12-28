import { Effect } from "effect";
import { Marked } from "marked";
import { runSpec } from "../effect/suite";
import { reloadApp } from "../helpers/app";
import { describe } from "../helpers/test";
import {
  COMPOSER_EDITOR,
  getBlockEditor,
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
  }
);
