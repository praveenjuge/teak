import type { WebRoute } from "@e2e-dev/web";
import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { appPath, reloadApp } from "../helpers/app";
import { describe } from "../helpers/test";
import { DIALOG_EDITOR, getBlockEditor, goToEnd } from "./editor-library";
import { expect, generateTestContent, test } from "./fixtures";

const RESPONSIVE_KEYSTROKE_TIMEOUT_MS = 30_000;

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

    test("closing a card preserves the existing save-on-close behavior", ({
      browser,
      library,
    }) =>
      runSpec(
        Effect.gen(function* () {
          const original = generateTestContent("Cancel");
          const id = yield* library.create(original);
          const dialog = yield* library.open(id);
          yield* getBlockEditor(dialog).pipe(
            Effect.flatMap((value) =>
              Effect.promise(() => value.fill(`${original} edited`))
            )
          );
          yield* Effect.promise(() => browser.keyboard.press("Escape"));
          yield* Effect.promise(() => expect(dialog).toBeHidden());
          yield* Effect.promise(() =>
            expect
              .poll(() => runSpec(library.read(id)))
              .toBe(`${original} edited`)
          );
          yield* library.open(id).pipe(
            Effect.flatMap((value) =>
              Effect.promise(() =>
                expect(
                  value.getByRole("textbox", "Markdown content", {
                    exact: false,
                  })
                ).toHaveText(`${original} edited`)
              )
            )
          );
        })
      ));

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

    test("rejects oversized ASCII and Unicode edits without losing the draft", ({
      screen,
      webAccount: _signedIn,
    }) =>
      runSpec(
        Effect.gen(function* () {
          const composer = screen.getByRole("group", "Markdown content editor");
          const input = yield* getBlockEditor(composer);
          for (const valid of [
            "a".repeat(512 * 1024),
            "é".repeat(256 * 1024),
          ]) {
            yield* Effect.promise(() => input.fill(valid));
            yield* Effect.promise(() => expect(input).toHaveText(valid));
            yield* Effect.promise(() => input.press("End"));
            yield* Effect.promise(() =>
              input.pressSequentially("x", {
                timeout: RESPONSIVE_KEYSTROKE_TIMEOUT_MS,
              })
            );
            yield* Effect.promise(() => expect(input).toHaveText(valid));
            yield* Effect.promise(() =>
              expect(
                screen
                  .getByText("Notes can be up to 512 KiB of UTF-8 text", {
                    exact: false,
                  })
                  .first()
              ).toBeVisible()
            );
          }
        })
      ));

    test("accepts typing up to exactly the UTF-8 limit", ({
      screen,
      webAccount: _signedIn,
    }) =>
      runSpec(
        Effect.gen(function* () {
          const composer = screen.getByRole("group", "Markdown content editor");
          const input = yield* getBlockEditor(composer);
          const draft = `${"é".repeat(256 * 1024 - 1)}a`;
          yield* Effect.promise(() => input.fill(draft));
          yield* Effect.promise(() => expect(input).toHaveText(draft));
          yield* Effect.promise(() => input.press("End"));
          yield* Effect.promise(() => input.pressSequentially("x"));
          yield* Effect.promise(() => expect(input).toHaveText(`${draft}x`));
        })
      ));

    test("a failed save keeps the draft and can be retried", ({
      browser,
      library,
    }) =>
      runSpec(
        Effect.gen(function* () {
          const original = generateTestContent("Retry");
          const id = yield* library.create(original);
          let failed = false;
          // The dialog saves its text with `PATCH /v1/cards/:cardId`.
          yield* Effect.promise(() =>
            browser.route(/\/v1\/cards\/[^/?]+$/, (route) =>
              runSpec(
                Effect.gen(function* () {
                  if (failed || route.request.method !== "PATCH") {
                    yield* Effect.promise(() => route.fallback());
                    return;
                  }
                  failed = true;
                  yield* Effect.promise(() =>
                    route.fulfill({
                      status: 500,
                      json: {
                        code: "INTERNAL_ERROR",
                        error: "Editor test save failure",
                      },
                    })
                  );
                })
              )
            )
          );
          yield* reloadApp(browser);
          const dialog = yield* library.open(id);
          const blocks = yield* getBlockEditor(dialog);
          yield* Effect.promise(() => blocks.fill(`${original} edited`));
          yield* Effect.promise(() => expect.poll(() => failed).toBe(true));
          yield* Effect.promise(() =>
            expect(dialog.getByText("Couldn't save")).toBeVisible()
          );
          expect(yield* library.read(id)).toBe(original);
          yield* Effect.promise(() =>
            expect(blocks).toHaveText(`${original} edited`)
          );
          yield* Effect.promise(() => blocks.press("ControlOrMeta+Enter"));
          yield* Effect.promise(() =>
            expect
              .poll(() => runSpec(library.read(id)))
              .toBe(`${original} edited`)
          );
        })
      ));

    test("typing keeps its place when the note changes elsewhere", ({
      browser,
      library,
    }) =>
      runSpec(
        Effect.gen(function* () {
          const first = generateTestContent("Caret");
          const original = `${first}\n\nSecond`;
          const id = yield* library.create(original);
          const dialog = yield* library.open(id);
          const editor = yield* getBlockEditor(dialog);
          yield* goToEnd(browser, DIALOG_EDITOR);
          yield* Effect.promise(() => editor.pressSequentially(" line"));
          yield* Effect.promise(() =>
            expect
              .poll(() => runSpec(library.read(id)))
              .toBe(`${original} line`)
          );
          // End scrolls the page on macOS. Set the same caret on every platform.
          yield* goToEnd(browser, `${DIALOG_EDITOR} > p:first-child`);
          yield* Effect.promise(() =>
            library.client.cards.update(id, {
              content: `${original} line, changed elsewhere`,
            })
          );
          yield* Effect.promise(() =>
            expect(editor).toContainText("changed elsewhere")
          );
          yield* Effect.promise(() => editor.pressSequentially(" typed"));
          yield* Effect.promise(() =>
            expect
              .poll(() => runSpec(library.read(id)))
              .toBe(`${first} typed\n\nSecond line, changed elsewhere`)
          );
        })
      ));

    test("angle brackets and ampersands save as typed", ({
      browser,
      library,
    }) =>
      runSpec(
        Effect.gen(function* () {
          const original = generateTestContent("Brackets");
          const id = yield* library.create(original);
          const dialog = yield* library.open(id);
          const editor = yield* getBlockEditor(dialog);
          yield* goToEnd(browser, DIALOG_EDITOR);
          yield* Effect.promise(() =>
            editor.pressSequentially(" a > b & c < d")
          );
          yield* Effect.promise(() =>
            expect
              .poll(() => runSpec(library.read(id)))
              .toBe(`${original} a > b & c < d`)
          );
          yield* Effect.promise(() => editor.press("Enter"));
          yield* Effect.promise(() => editor.pressSequentially("> "));
          yield* Effect.promise(() => editor.press("ControlOrMeta+z"));
          yield* Effect.promise(() => editor.pressSequentially("quote"));
          yield* Effect.promise(() =>
            expect
              .poll(() => runSpec(library.read(id)))
              .toBe(`${original} a > b & c < d\n\n\\> quote`)
          );
          // A note saved by an older version, with entities, opens as text.
          const old = yield* library.create("&gt; old quote");
          yield* library
            .open(old)
            .pipe(
              Effect.flatMap((value) =>
                Effect.promise(() =>
                  expect(
                    value.getByRole("textbox", "Markdown content")
                  ).toHaveText("> old quote")
                )
              )
            );
        })
      ));

    test("trailing blank lines reach the saved draft", ({ browser, library }) =>
      runSpec(
        Effect.gen(function* () {
          const original = generateTestContent("Blank line");
          const id = yield* library.create(original);
          const dialog = yield* library.open(id);
          const editor = yield* getBlockEditor(dialog);
          yield* goToEnd(browser, DIALOG_EDITOR);
          yield* Effect.promise(() => editor.press("Enter"));
          yield* Effect.promise(() => editor.press("ControlOrMeta+Enter"));
          yield* Effect.promise(() =>
            expect.poll(() => runSpec(library.read(id))).toBe(`${original}\n\n`)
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
