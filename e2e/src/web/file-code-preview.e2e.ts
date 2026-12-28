import { readFileSync } from "node:fs";
import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { gotoApp, reloadApp } from "../helpers/app";
import { type Browser, describe } from "../helpers/test";
import { expect, test } from "./fixtures";

const SOURCE = readFileSync(
  new URL("./preview-fixtures/code-preview.ts", import.meta.url),
  "utf8"
);
const PREVIEW = '[role="dialog"] pre[data-not-typeset]';

const expectSourcePreview = Effect.fnUntraced(function* (browser: Browser) {
  yield* Effect.promise(() =>
    expect(browser.locator(PREVIEW)).toBeVisible({ timeout: 30_000 })
  );
  yield* Effect.promise(() =>
    expect
      .poll(() =>
        browser.evaluate(
          (selector: string) =>
            document.querySelector(`${selector} code`)?.textContent ?? null,
          PREVIEW
        )
      )
      .toBe(SOURCE)
  );
  // The server sends the code with its colours, so they show together.
  const appearanceOf = () =>
    Effect.promise(() =>
      browser.evaluate((selector: string) => {
        const pre = document.querySelector(selector);
        if (!pre) {
          throw new Error("Source preview is missing");
        }
        const style = getComputedStyle(pre);
        const coloredTokens = [...pre.querySelectorAll("code span")].filter(
          (token) =>
            Boolean(token.textContent?.trim()) &&
            getComputedStyle(token).color !== style.color
        ).length;
        return {
          background: style.backgroundColor,
          coloredTokens,
          scriptElements: pre.querySelectorAll("script").length,
          scriptRan: "__teakCodePreviewExecuted" in window,
        };
      }, PREVIEW)
    );
  yield* Effect.promise(() =>
    expect
      .poll(() =>
        runSpec(appearanceOf().pipe(Effect.map((value) => value.coloredTokens)))
      )
      .toBeGreaterThan(0)
  );
  const appearance = yield* appearanceOf();
  expect(appearance.background).toBe("rgb(30, 30, 30)");
  expect(appearance.scriptElements).toBe(0);
  expect(appearance.scriptRan).toBe(false);
});

describe("File code previews and native labels", () => {
  test(
    "an uploaded source file keeps highlighted, inert code after reload",
    {
      timeout: 180_000,
    },
    ({ browser, library }) =>
      runSpec(
        Effect.gen(function* () {
          yield* gotoApp(browser, "/");
          yield* Effect.promise(() =>
            browser.evaluate((source: string) => {
              const dataTransfer = new DataTransfer();
              dataTransfer.items.add(
                new File([source], "code-preview.ts", {
                  type: "text/typescript",
                })
              );
              for (const type of ["dragenter", "dragover", "drop"]) {
                document.body.dispatchEvent(
                  new DragEvent(type, {
                    bubbles: true,
                    cancelable: true,
                    dataTransfer,
                  })
                );
              }
              return null;
            }, SOURCE)
          );

          yield* Effect.promise(() =>
            expect
              .poll(
                () =>
                  runSpec(
                    Effect.gen(function* () {
                      const cards = (yield* Effect.promise(() =>
                        library.client.cards.list({ include: "metadata" })
                      )).items;
                      const uploaded = cards.find(
                        (card) => card.fileName === "code-preview.ts"
                      );
                      if (uploaded?.id && !library.ids.includes(uploaded.id)) {
                        library.ids.push(uploaded.id);
                      }
                      return Boolean(uploaded);
                    })
                  ),
                { timeout: 60_000 }
              )
              .toBe(true)
          );
          const id = library.ids[0];
          if (!id) {
            return yield* Effect.die(
              new Error("Uploaded source file was not stored")
            );
          }
          yield* Effect.promise(() =>
            browser.locator(`[data-card-id="${id}"]`).click()
          );
          yield* expectSourcePreview(browser);
          yield* Effect.promise(() =>
            expect
              .poll(() =>
                runSpec(
                  Effect.promise(() => browser.url()).pipe(
                    Effect.map((value) =>
                      new URL(value).searchParams.get("card")
                    )
                  )
                )
              )
              .toBe(id)
          );
          yield* reloadApp(browser);
          yield* expectSourcePreview(browser);
        })
      )
  );

  test("clicking the API-key name label focuses its input", ({
    browser,
    screen,
    webAccount: _signedIn,
  }) =>
    runSpec(
      Effect.gen(function* () {
        yield* gotoApp(browser, "/settings/integrations");
        const panel = screen.getByRole("region", "API keys");
        const create = panel.getByRole("button", "Create key");
        const dialog = screen.getByRole("dialog", "Create key");
        const label = dialog.getByText("Name (optional)");
        const name = dialog.getByRole("textbox", "Name (optional)");
        yield* Effect.promise(() => create.click());
        yield* Effect.promise(() =>
          dialog.getByRole("button", "Cancel").focus()
        );
        yield* Effect.promise(() => label.click());
        yield* Effect.promise(() => expect(name).toBeFocused());
        yield* Effect.promise(() => expect(name).toHaveValue(""));
        yield* Effect.promise(() =>
          expect(screen.getByRole("textbox", "New API key")).toHaveCount(0)
        );
      })
    ));
});
