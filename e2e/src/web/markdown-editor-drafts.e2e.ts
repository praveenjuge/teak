import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { gotoApp } from "../helpers/app";
import { describe } from "../helpers/test";
import { DIALOG_EDITOR, getBlockEditor, goToEnd } from "./editor-library";
import { expect, generateTestContent, test } from "./fixtures";

describe("Markdown editor: drafts and saving", () => {
  test("fullscreen transitions preserve drafts without saving", ({
    browser,
    screen,
    library,
  }) =>
    runSpec(
      Effect.gen(function* () {
        yield* gotoApp(browser, "/");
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
        yield* Effect.promise(() => fullscreen.pressSequentially(" continued"));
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
          expect.poll(() => runSpec(library.read(id))).toBe(`${original} last`)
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
        yield* gotoApp(browser, "/");
        const composer = screen.getByRole("group", "Markdown content editor");
        const editor = yield* getBlockEditor(composer);
        yield* Effect.promise(() => editor.fill(marker));
        yield* Effect.promise(() => screen.getByRole("button", "Save").click());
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
});
