import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { gotoApp, newNote } from "../helpers/app";
import { expectProblem } from "../helpers/page-watch";
import { describe } from "../helpers/test";
import { goToEnd, NOTE_EDITOR } from "./editor-library";
import { expect, generateTestContent, test } from "./fixtures";

describe("Markdown editor: drafts and saving", () => {
  test("text typed right before Escape is saved as the window closes", ({
    browser,
    library,
  }) =>
    runSpec(
      Effect.gen(function* () {
        const original = generateTestContent("Quick close");
        const id = yield* library.create(original);
        const window = yield* library.edit(id);
        yield* goToEnd(browser, NOTE_EDITOR);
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
        yield* Effect.promise(() => expect(window).toHaveCount(0));
        yield* Effect.promise(() =>
          expect.poll(() => runSpec(library.read(id))).toBe(`${original} last`)
        );
      })
    ));

  test("a failed save puts the note back on the first card", ({
    browser,
    screen,
    webAccount: _signedIn,
  }) =>
    runSpec(
      Effect.gen(function* () {
        const marker = generateTestContent("Failed save restore");
        let held: (() => void) | undefined;
        let refused = false;
        expectProblem(browser, "error", /Editor test card limit/);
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
        const draft = browser.locator(
          "[data-new-note-composer] .composer-text"
        );
        const editor = yield* newNote({ browser, screen });
        yield* Effect.promise(() => editor.fill(marker));
        yield* Effect.promise(() => screen.getByRole("button", "Save").click());
        yield* Effect.promise(() =>
          expect
            .poll(() => held !== undefined, { message: "Hold the card save" })
            .toBe(true)
        );
        yield* Effect.promise(() => expect(draft).toHaveText("Write a note…"));
        held?.();
        yield* Effect.promise(() => expect(draft).toHaveText(marker));
      })
    ));
});
