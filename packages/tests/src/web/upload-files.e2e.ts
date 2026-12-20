import type { CardListItem } from "teak-sdk";
import { gotoApp } from "../helpers/app";
import { expect, test } from "./fixtures";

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

  let card: CardListItem | undefined;
  await expect
    .poll(
      async () => {
        const cards = (await library.client.cards.list({ include: "metadata" }))
          .items;
        card = cards.find((item) => item.fileName === fileName);
        return card?.type;
      },
      { timeout: 30_000 }
    )
    .toBe("image");
  expect(card?.mimeType ?? null).toBe("image/png");
  expect(card?.fileSize ?? 0).toBeGreaterThan(0);
  await tile.click();
  const image = browser.locator('[role="dialog"] img[data-fit="contain"]');
  await expect(image).toBeVisible();
  await expect(
    browser.locator('[role="dialog"] [data-slot="media-loading"]')
  ).toHaveCount(0);
  await expect
    .poll(() =>
      browser.evaluate(
        () =>
          document.querySelector<HTMLImageElement>(
            '[role="dialog"] img[data-fit="contain"]'
          )?.naturalWidth ?? 0
      )
    )
    .toBeGreaterThan(0);
});
