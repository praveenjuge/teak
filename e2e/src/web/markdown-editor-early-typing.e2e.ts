import type { WebRoute } from "@e2e-dev/web";
import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { appPath, gotoApp, gotoServerDrawn, reloadApp } from "../helpers/app";
import { describe } from "../helpers/test";
import { getBlockEditor } from "./editor-library";
import { expect, generateTestContent, test } from "./fixtures";

describe("Markdown editor: typing before the page is live", () => {
  const slowScripts = (delay: number) => (route: WebRoute) =>
    Effect.runPromise(
      Effect.sleep(delay).pipe(
        Effect.andThen(Effect.tryPromise(() => route.continue())),
        // The page left before its script came.
        Effect.ignore
      )
    );

  test("text typed before a slow page is live joins the stored draft", ({
    browser,
    library: _signedIn,
    screen,
  }) =>
    runSpec(
      Effect.gen(function* () {
        yield* gotoApp(browser, "/");
        const composer = screen.getByRole("group", "Markdown content editor");
        yield* getBlockEditor(composer).pipe(
          Effect.flatMap((value) =>
            Effect.promise(() => value.fill("kept from before"))
          )
        );
        yield* Effect.promise(() =>
          browser.route(/\/assets\/[^?]+\.js/, slowScripts(1500))
        );
        const drawn = browser.locator("[data-editor-fallback]");
        const { loaded } = yield* gotoServerDrawn(browser, "/", drawn);
        yield* Effect.promise(() => drawn.click());
        // Done typing well before any script arrives.
        yield* Effect.promise(() => browser.keyboard.type("typed early"));
        yield* Effect.promise(() => loaded);
        const both = /^kept from before\s*typed early$/;
        yield* getBlockEditor(composer).pipe(
          Effect.flatMap((value) =>
            Effect.promise(() => expect(value).toHaveText(both))
          )
        );

        yield* Effect.promise(() => browser.unroute(/\/assets\/[^?]+\.js/));
        yield* reloadApp(browser);
        yield* getBlockEditor(composer).pipe(
          Effect.flatMap((value) =>
            Effect.promise(() => expect(value).toHaveText(both))
          )
        );
      })
    ));

  for (const delay of [100, 900]) {
    test(`typing while the page loads stays in the composer (scripts ${delay} ms late)`, ({
      browser,
      library,
      screen,
    }) =>
      runSpec(
        Effect.gen(function* () {
          yield* library.create(generateTestContent("Already here"));
          yield* Effect.promise(() =>
            browser.route(/\/assets\/[^?]+\.js/, slowScripts(delay))
          );
          // Drawn by the server, so it takes keys before any script has run.
          const drawn = browser.locator("[data-editor-fallback]");
          const { loaded } = yield* gotoServerDrawn(browser, "/", drawn);
          yield* Effect.promise(() => drawn.click());
          // Long enough to still be typing when the page takes over.
          const text = new Array(5)
            .fill("each of these keys is a shortcut anywhere else on the page")
            .join(", ");
          for (const character of text) {
            yield* Effect.promise(() => browser.keyboard.type(character));
          }
          yield* Effect.promise(() => loaded);
          const more = text.replaceAll("these", "those");
          const composer = screen.getByRole("group", "Markdown content editor");
          const editor = yield* getBlockEditor(composer);
          yield* Effect.promise(() => expect(editor).toHaveText(text));
          yield* Effect.promise(() => expect(editor).toBeFocused());
          expect(
            new URL(yield* Effect.promise(() => browser.url())).search
          ).toBe("");

          // Again, now that the browser holds a draft the server knows nothing of.
          yield* Effect.promise(() => browser.goto("about:blank"));
          const reloaded = browser.goto(appPath("/"));
          yield* Effect.promise(() =>
            browser
              .locator(
                "[data-new-note-composer] :is(textarea, [contenteditable=true])"
              )
              .click()
          );
          for (const character of more) {
            yield* Effect.promise(() => browser.keyboard.type(character));
          }
          yield* Effect.promise(() => reloaded);
          // The draft may be back before the click, which then lands inside it:
          // wherever that is, every key is there, in one piece.
          const around = () =>
            runSpec(
              Effect.gen(function* () {
                const written =
                  (yield* Effect.promise(() => editor.textContent())) ?? "";
                return written.includes(more)
                  ? written.replace(more, "").trim()
                  : `Not in one piece: ${written}`;
              })
            );
          yield* Effect.promise(() => expect.poll(around).toBe(text));
          yield* Effect.promise(() => expect(editor).toBeFocused());
          expect(
            new URL(yield* Effect.promise(() => browser.url())).search
          ).toBe("");

          yield* Effect.promise(() => browser.unroute(/\/assets\/[^?]+\.js/));
          yield* reloadApp(browser);
          yield* getBlockEditor(composer);
          yield* Effect.promise(() => expect.poll(around).toBe(text));
        })
      ));
  }
});
