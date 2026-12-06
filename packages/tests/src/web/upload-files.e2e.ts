import { api } from "@teak/convex";
import type { Doc } from "@teak/convex/_generated/dataModel";
import { gotoApp } from "../helpers/app";
import { expect, test } from "./fixtures";

/**
 * e2e has no file-chooser fixture, and "Upload files" makes its file input on
 * demand. Stands in for the person picking a file: the next file input that
 * opens gets `fileName`, a small PNG drawn here, and announces the change.
 */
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

test("a picture uploaded from New → Upload files becomes an image card", {
  timeout: 90_000,
}, async ({ browser, screen, library }) => {
  const fileName = `upload-${Date.now().toString(36)}.png`;
  await gotoApp(browser, "/");
  await browser.evaluate(
    `(${pickImageOnNextChooser.toString()})(${JSON.stringify(fileName)})()`
  );

  await screen
    .getByRole("navigation", "Menu")
    .getByRole("button", "New")
    .click();
  await screen.getByRole("menuitem", "Upload files", { exact: false }).click();
  await expect(screen.getByText("File uploaded")).toBeVisible({
    timeout: 30_000,
  });
  const tile = screen.getByRole("button", `Image: ${fileName}`);
  await expect(tile).toBeVisible({ timeout: 30_000 });

  let card: Doc<"cards"> | undefined;
  await expect
    .poll(
      async () => {
        const cards: Doc<"cards">[] = await library.client.query(
          api.cards.getCards,
          {}
        );
        card = cards.find((item) => item.fileMetadata?.fileName === fileName);
        return card?.type;
      },
      { timeout: 30_000 }
    )
    .toBe("image");
  if (card) {
    library.ids.push(card._id);
  }
  expect(card?.fileMetadata?.mimeType).toBe("image/png");
  expect(card?.fileMetadata?.fileSize).toBeGreaterThan(0);
});
