import type { WebRoute } from "@e2e-dev/web";
import { Deferred, Effect } from "effect";
import { runSpec } from "../effect/suite";
import {
  appPath,
  gotoApp,
  gotoServerDrawn,
  newNote,
  noteEditor,
  noteWindow,
  reloadApp,
} from "../helpers/app";
import { describe } from "../helpers/test";
import { expect, generateTestContent, test } from "./fixtures";

describe("Markdown editor: typing before the page is live", () => {
  const scriptsAfter = (wait: Effect.Effect<void>) => (route: WebRoute) =>
    Effect.runPromise(
      wait.pipe(
        Effect.andThen(Effect.tryPromise(() => route.continue())),
        // The page left before its script came.
        Effect.ignore
      )
    );
  const slowScripts = (delay: number) => scriptsAfter(Effect.sleep(delay));

  test("text typed before a slow page is live joins the stored draft", ({
    browser,
    library: _signedIn,
    screen,
  }) =>
    runSpec(
      Effect.gen(function* () {
        yield* gotoApp(browser, "/");
        const editor = yield* newNote({ browser, screen });
        yield* Effect.promise(() => editor.fill("kept from before"));
        // Held, not slowed: an app that starts first draws this box too, for
        // a moment, when a busy server sent its page without one.
        const typed = yield* Deferred.make<void>();
        yield* Effect.promise(() =>
          browser.route(
            /\/assets\/[^?]+\.js/,
            scriptsAfter(Deferred.await(typed))
          )
        );
        const drawn = browser.locator("[data-editor-fallback]");
        const { loaded } = yield* gotoServerDrawn(browser, "/", drawn);
        yield* Effect.promise(() => drawn.click());
        yield* Effect.promise(() => browser.keyboard.type("typed early"));
        yield* Deferred.succeed(typed, undefined);
        yield* Effect.promise(() => loaded);
        const both = /^kept from before\s*typed early$/;
        yield* Effect.promise(() => expect(editor).toHaveText(both));

        yield* Effect.promise(() => browser.unroute(/\/assets\/[^?]+\.js/));
        yield* reloadApp(browser);
        yield* newNote({ browser, screen });
        yield* Effect.promise(() => expect(editor).toHaveText(both));
      })
    ));

  test("what is typed while a new note's window loads is in it", ({
    browser,
    webAccount: _signedIn,
  }) =>
    runSpec(
      Effect.gen(function* () {
        yield* Effect.promise(() =>
          browser.route(/\/assets\/NewNoteWindow[^?]+\.js/, slowScripts(2500))
        );
        yield* gotoApp(browser, "/tags");
        yield* Effect.promise(() => browser.keyboard.press("n"));
        // Each of these letters is a shortcut on the page.
        const text = "read, a new line and gl";
        for (const character of text) {
          yield* Effect.promise(() => browser.keyboard.type(character));
        }
        yield* Effect.promise(() => browser.keyboard.press("Backspace"));
        expect(yield* Effect.promise(() => noteWindow(browser).count())).toBe(
          0
        );
        const editor = noteEditor(browser);
        yield* Effect.promise(() => expect(editor).toBeFocused());
        yield* Effect.promise(() => browser.keyboard.type("o on"));
        yield* Effect.promise(() =>
          expect(editor).toHaveText("read, a new line and go on")
        );
      })
    ));

  test("N and / work before the page is live", ({ browser, library, screen }) =>
    runSpec(
      Effect.gen(function* () {
        const id = yield* library.create(generateTestContent("Stays put"));
        yield* Effect.promise(() =>
          browser.route(/\/assets\/[^?]+\.js/, slowScripts(900))
        );
        const drawn = browser.locator("[data-editor-fallback]");
        const { loaded } = yield* gotoServerDrawn(browser, "/", drawn);
        yield* Effect.promise(() => browser.keyboard.press("n"));
        // K picks a card, E archives it and O opens it anywhere else. Long
        // enough to still be typing when the page takes over.
        const text = new Array(5)
          .fill("keep every one of these keys in the note")
          .join(", ");
        for (const character of text) {
          yield* Effect.promise(() => browser.keyboard.type(character));
        }
        yield* Effect.promise(() => loaded);
        const editor = noteEditor(browser);
        yield* Effect.promise(() => expect(editor).toHaveText(text));
        yield* Effect.promise(() => expect(editor).toBeFocused());
        const { isArchived } = yield* Effect.promise(() =>
          library.client.cards.get(id)
        );
        expect(isArchived).toBe(false);

        const search = screen.getByRole("combobox");
        const again = yield* gotoServerDrawn(browser, "/", search);
        yield* Effect.promise(() => browser.keyboard.press("/"));
        yield* Effect.promise(() => browser.keyboard.type("nook"));
        yield* Effect.promise(() => expect(search).toHaveValue("nook"));
        yield* Effect.promise(() => again.loaded);
        yield* Effect.promise(() =>
          expect
            .poll(() =>
              browser.url().then((url) => new URL(url).searchParams.get("q"))
            )
            .toBe("nook")
        );
      })
    ));

  test("N works before a page without the note box is live", ({
    browser,
    library,
    screen,
  }) =>
    runSpec(
      Effect.gen(function* () {
        const id = yield* library.create(
          generateTestContent("Stays a favorite")
        );
        yield* Effect.promise(() => library.client.cards.setFavorite(id, true));
        yield* Effect.promise(() =>
          browser.route(/\/assets\/[^?]+\.js/, slowScripts(900))
        );
        const search = screen.getByRole("combobox");
        const { loaded } = yield* gotoServerDrawn(
          browser,
          "/favorites",
          search
        );
        yield* Effect.promise(() => browser.keyboard.press("n"));
        const text = new Array(5)
          .fill("keep every one of these keys in the note")
          .join(", ");
        for (const character of text) {
          yield* Effect.promise(() => browser.keyboard.type(character));
        }
        yield* Effect.promise(() => loaded);
        const editor = noteEditor(browser);
        yield* Effect.promise(() => expect(editor).toHaveText(text));
        yield* Effect.promise(() => expect(editor).toBeFocused());
        const { isArchived } = yield* Effect.promise(() =>
          library.client.cards.get(id)
        );
        expect(isArchived).toBe(false);
      })
    ));

  for (const delay of [100, 900]) {
    test(`typing while the page loads goes on in the note (scripts ${delay} ms late)`, ({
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
          // The box the server drew takes keys before any script has run. Once
          // the page is live, the first card is a button in its place.
          const drawn = browser.locator(
            "[data-new-note-composer] :is(textarea, button)"
          );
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
          // The note's window takes over what is being written.
          const editor = noteEditor(browser);
          yield* Effect.promise(() => expect(editor).toHaveText(text));
          yield* Effect.promise(() => expect(editor).toBeFocused());
          expect(
            new URL(yield* Effect.promise(() => browser.url())).search
          ).toBe("");

          // Again, now that the browser holds a draft the server knows nothing of.
          yield* Effect.promise(() => browser.goto("about:blank"));
          const reloaded = browser.goto(appPath("/"));
          yield* Effect.promise(() => drawn.click());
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
          yield* newNote({ browser, screen });
          yield* Effect.promise(() => expect.poll(around).toBe(text));
        })
      ));
  }
});
