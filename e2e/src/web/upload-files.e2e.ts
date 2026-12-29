import { Effect } from "effect";
import type { CardListItem } from "teak-sdk";
import { runSpec } from "../effect/suite";
import { gotoApp } from "../helpers/app";
import { expect, test } from "./fixtures";

// Runs in the page as text, so it stays plain JavaScript.
const pickImageOnNextChooser = (fileName: string) => async () => {
  const canvas = new OffscreenCanvas(64, 48);
  const context = canvas.getContext("2d");
  if (!context) {
    throw new Error("No 2D canvas");
  }
  context.fillStyle = "#3a7bd5";
  context.fillRect(0, 0, 64, 48);
  context.fillStyle = "#ffd93d";
  context.fillRect(16, 12, 32, 24);
  const image = new File([await canvas.convertToBlob()], fileName, {
    type: "image/png",
  });
  const click = HTMLInputElement.prototype.click;
  HTMLInputElement.prototype.click = function pick(this: HTMLInputElement) {
    if (this.type !== "file") {
      return click.call(this);
    }
    HTMLInputElement.prototype.click = click;
    const files = new DataTransfer();
    files.items.add(image);
    this.files = files.files;
    this.dispatchEvent(new Event("change", { bubbles: true }));
  };
  return null;
};

test(
  "a picture uploaded from New → Upload files becomes an image card",
  {
    timeout: 90_000,
  },
  ({ browser, screen, library }) =>
    runSpec(
      Effect.gen(function* () {
        const fileName = `upload-${Date.now().toString(36)}.png`;
        yield* gotoApp(browser, "/");
        yield* Effect.promise(() =>
          browser.evaluate(
            `(${pickImageOnNextChooser.toString()})(${JSON.stringify(fileName)})()`
          )
        );

        yield* Effect.promise(() =>
          screen
            .getByRole("navigation", "Menu")
            .getByRole("button", "New")
            .click()
        );
        yield* Effect.promise(() =>
          screen.getByRole("menuitem", "Upload files", { exact: false }).click()
        );
        yield* Effect.promise(() =>
          expect(screen.getByText("File uploaded")).toBeVisible({
            timeout: 30_000,
          })
        );
        const tile = screen.getByRole("button", `Image: ${fileName}`);
        yield* Effect.promise(() =>
          expect(tile).toBeVisible({ timeout: 30_000 })
        );

        let card: CardListItem | undefined;
        yield* Effect.promise(() =>
          expect
            .poll(
              () =>
                runSpec(
                  Effect.gen(function* () {
                    const cards = (yield* Effect.promise(() =>
                      library.client.cards.list({ include: "metadata" })
                    )).items;
                    card = cards.find((item) => item.fileName === fileName);
                    return card?.type;
                  })
                ),
              { timeout: 30_000 }
            )
            .toBe("image")
        );
        expect(card?.mimeType ?? null).toBe("image/png");
        expect(card?.fileSize ?? 0).toBeGreaterThan(0);
        yield* Effect.promise(() => tile.click());
        const image = browser.locator(
          '[role="dialog"] main img:not([data-slot="media-loading"] img)'
        );
        yield* Effect.promise(() => expect(image).toBeVisible());
        yield* Effect.promise(() =>
          expect(
            browser.locator('[role="dialog"] [data-slot="media-loading"]')
          ).toHaveCount(0)
        );
        yield* Effect.promise(() =>
          expect
            .poll(() =>
              browser.evaluate(
                () =>
                  document.querySelector<HTMLImageElement>(
                    '[role="dialog"] main img:not([data-slot="media-loading"] img)'
                  )?.naturalWidth ?? 0
              )
            )
            .toBeGreaterThan(0)
        );

        // The picture opens over the whole window and closes back to the card.
        const enlarge = browser.locator('[role="dialog"] main button').first();
        const press = (key: string) =>
          Effect.promise(() => browser.keyboard.press(key));
        const close = browser.locator("[data-lightbox] button");
        yield* Effect.promise(() => enlarge.click());
        yield* Effect.promise(() => expect(close).toBeVisible());
        yield* press("ArrowRight");
        yield* press("Escape");
        yield* Effect.promise(() => expect(close).toBeHidden());
        yield* Effect.promise(() => expect(image).toBeVisible());
        yield* Effect.promise(() => expect(enlarge).toBeFocused());
        yield* press("Enter");
        yield* Effect.promise(() => close.click());
        yield* Effect.promise(() => expect(close).toBeHidden());
        yield* Effect.promise(() => expect(image).toBeVisible());
      })
    )
);
