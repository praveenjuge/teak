import type { WebRoute } from "@e2e-dev/web";
import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { appPath, reloadApp } from "../helpers/app";
import { describe } from "../helpers/test";
import { DIALOG_EDITOR, getBlockEditor, goToEnd } from "./editor-library";
import { expect, generateTestContent, test } from "./fixtures";

describe(
  "Markdown editor: drafts and saving",
  {
    trace: "on",
    video: "retain-on-failure",
  },
  () => {
    test("fullscreen transitions preserve drafts without saving", ({
      browser,
      screen,
      library,
    }) =>
      runSpec(
        Effect.gen(function* () {
          const marker = generateTestContent("Fullscreen draft");
          const composer = screen.getByRole("group", "Markdown content editor");
          const count = () =>
            Effect.promise(() => library.client.cards.list({})).pipe(
              Effect.map((value) => value.items.length)
            );
          const before = yield* count();
          const blocks = yield* getBlockEditor(composer);
          yield* Effect.promise(() => blocks.fill(marker));
          yield* Effect.promise(() => blocks.press("ControlOrMeta+e"));
          const dialog = screen.getByRole("dialog");
          const fullscreen = yield* getBlockEditor(dialog);
          yield* goToEnd(browser, DIALOG_EDITOR);
          yield* Effect.promise(() =>
            fullscreen.pressSequentially(" continued")
          );
          yield* Effect.promise(() =>
            dialog.getByRole("button", "Close").click()
          );
          yield* Effect.promise(() => expect(dialog).toBeHidden());
          yield* getBlockEditor(composer).pipe(
            Effect.flatMap((value) =>
              Effect.promise(() =>
                expect(value).toHaveText(`${marker} continued`)
              )
            )
          );
          expect(yield* count()).toBe(before);
        })
      ));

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
          const composer = screen.getByRole("group", "Markdown content editor");
          yield* getBlockEditor(composer).pipe(
            Effect.flatMap((value) =>
              Effect.promise(() => value.fill("kept from before"))
            )
          );
          yield* Effect.promise(() =>
            browser.route(/\/assets\/[^?]+\.js/, slowScripts(1500))
          );
          yield* Effect.promise(() => browser.goto("about:blank"));
          const loaded = browser.goto(appPath("/"));
          yield* Effect.promise(() =>
            browser.locator("[data-editor-fallback]").click()
          );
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
            const loaded = browser.goto(appPath("/"));
            // Drawn by the server, so it takes keys before any script has run.
            yield* Effect.promise(() =>
              browser.locator("[data-editor-fallback]").click()
            );
            // Long enough to still be typing when the page takes over.
            const text = new Array(5)
              .fill(
                "each of these keys is a shortcut anywhere else on the page"
              )
              .join(", ");
            for (const character of text) {
              yield* Effect.promise(() => browser.keyboard.type(character));
            }
            yield* Effect.promise(() => loaded);
            const more = text.replaceAll("these", "those");
            const composer = screen.getByRole(
              "group",
              "Markdown content editor"
            );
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

    test("text typed right before Escape is saved as the card closes", ({
      browser,
      library,
    }) =>
      runSpec(
        Effect.gen(function* () {
          const original = generateTestContent("Quick close");
          const id = yield* library.create(original);
          const dialog = yield* library.open(id);
          yield* getBlockEditor(dialog);
          yield* goToEnd(browser, DIALOG_EDITOR);
          // Escape in the same task as the edit, faster than any two calls from here.
          yield* Effect.promise(() =>
            browser.evaluate(() => {
              document.execCommand("insertText", false, " last");
              queueMicrotask(() =>
                document.activeElement?.dispatchEvent(
                  new KeyboardEvent("keydown", {
                    bubbles: true,
                    cancelable: true,
                    key: "Escape",
                  })
                )
              );
              return null;
            })
          );
          yield* Effect.promise(() => expect(dialog).toBeHidden());
          yield* Effect.promise(() =>
            expect
              .poll(() => runSpec(library.read(id)))
              .toBe(`${original} last`)
          );
        })
      ));

    test("a failed save puts the draft back in the composer", ({
      browser,
      screen,
      webAccount: _signedIn,
    }) =>
      runSpec(
        Effect.gen(function* () {
          const marker = generateTestContent("Failed save restore");
          let held: (() => void) | undefined;
          let refused = false;
          // The composer saves with `POST /v1/cards`.
          yield* Effect.promise(() =>
            browser.route(/\/v1\/cards$/, (route) =>
              runSpec(
                Effect.gen(function* () {
                  if (route.request.method !== "POST") {
                    yield* Effect.promise(() => route.fallback());
                    return;
                  }
                  yield* Effect.callback<void>((resume) => {
                    held = () => resume(Effect.void);
                  });
                  refused = true;
                  yield* Effect.promise(() =>
                    route.fulfill({
                      status: 409,
                      json: {
                        code: "CARD_LIMIT_REACHED",
                        error: "Editor test card limit",
                      },
                    })
                  );
                })
              )
            )
          );
          yield* Effect.promise(() =>
            browser.route(/\/app\/auth\/getCardCreationStatus$/, (route) =>
              runSpec(
                Effect.gen(function* () {
                  if (refused) {
                    yield* Effect.promise(() =>
                      route.fulfill({
                        json: { canCreateCard: false, hasPremium: false },
                      })
                    );
                    return;
                  }
                  yield* Effect.promise(() => route.fallback());
                })
              )
            )
          );
          yield* reloadApp(browser);
          const composer = screen.getByRole("group", "Markdown content editor");
          const editor = yield* getBlockEditor(composer);
          yield* Effect.promise(() => editor.fill(marker));
          yield* Effect.promise(() =>
            screen.getByRole("button", "Save").click()
          );
          yield* Effect.promise(() =>
            expect
              .poll(() => held !== undefined, { message: "Hold the card save" })
              .toBe(true)
          );
          yield* Effect.promise(() => expect(editor).toHaveText(""));
          held?.();
          yield* Effect.promise(() => expect(editor).toHaveText(marker));
        })
      ));
  }
);
