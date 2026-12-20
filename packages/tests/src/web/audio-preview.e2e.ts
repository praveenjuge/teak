import { expect, test } from "./fixtures";

test("uploaded audio plays, pauses and seeks in the card", async ({
  browser,
  library,
  screen,
}) => {
  const name = `recording-${Date.now()}.wav`;
  await browser.evaluate((fileName: string) => {
    // Eight seconds of silent mono PCM. Exercise the browser's real audio decoder.
    const length = 8000 * 8;
    const bytes = new Uint8Array(44 + length);
    const view = new DataView(bytes.buffer);
    const write = (offset: number, text: string) =>
      bytes.set(new TextEncoder().encode(text), offset);
    write(0, "RIFF");
    view.setUint32(4, 36 + length, true);
    write(8, "WAVEfmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, 8000, true);
    view.setUint32(28, 8000, true);
    view.setUint16(32, 1, true);
    view.setUint16(34, 8, true);
    write(36, "data");
    view.setUint32(40, length, true);
    bytes.fill(128, 44);
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([bytes], fileName, { type: "audio/wav" }));
    for (const type of ["dragenter", "dragover", "drop"]) {
      document.body.dispatchEvent(
        new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer })
      );
    }
    return null;
  }, name);
  await expect
    .poll(
      async () => {
        const cards = await library.client.cards.list({ include: "metadata" });
        const card = cards.items.find((item) => item.fileName === name);
        if (card && !library.ids.includes(card.id)) {
          library.ids.push(card.id);
        }
        return card?.type;
      },
      { timeout: 30_000 }
    )
    .toBe("audio");
  await browser.locator(`[data-card-id="${library.ids[0]}"]`).click();
  const dialog = screen.getByRole("dialog");
  await dialog.getByRole("button", "Play").click();
  const time = () =>
    browser.evaluate(() => document.querySelector("audio")?.currentTime ?? 0);
  await expect.poll(time).toBeGreaterThan(0);
  await dialog.getByRole("button", "Pause").click();
  await expect(dialog.getByRole("button", "Play")).toBeVisible();
  await dialog.getByRole("slider", "Seek").press("End");
  await expect.poll(time).toBeGreaterThan(7);
});
