import { afterAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Page } from "@/__tests__/helpers/page";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
const { act, openPage, renderHtml } = await import("@/__tests__/helpers/page");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const { Preview } = await import("./views");
afterAll(() => GlobalRegistrator.unregister());

test("a preview retries expired media once, falls back to a screenshot and accepts a replacement", async () => {
  const transport = await createAppTransport();
  const refresh = mock(() =>
    Promise.resolve({ url: "https://files.teakvault.com/cards/fresh.jpg" })
  );
  transport.onCall(() => refresh());
  const onFile = mock((_file: File) => undefined);
  const card = {
    id: "card_link",
    type: "link",
    url: "https://example.com/hello",
    content: "https://example.com/hello",
    linkPreviewImageUrl: "https://files.teakvault.com/cards/original.jpg",
    screenshotUrl: "https://example.com/screenshot.png",
  };
  const view = Preview({
    card: card as never,
    onEmit: (event) =>
      event._tag === "DroppedImage" ? onFile(event.file) : undefined,
  });
  const container = document.body.appendChild(document.createElement("div"));
  container.innerHTML = renderHtml(view, transport.client);
  let root: Page | undefined;
  const picture = () =>
    container.querySelector<HTMLImageElement>("img[alt]:not([alt=''])");
  const fail = () =>
    act(async () => {
      picture()?.dispatchEvent(new Event("error"));
      await Promise.resolve();
    });
  try {
    expect(container.querySelector("a")?.href).toBe(card.url);
    expect(picture()?.src).toBe(card.linkPreviewImageUrl);
    await act(() => {
      root = openPage(container, transport.client, view);
    });
    await fail();
    expect(picture()?.src).toBe(
      "https://files.teakvault.com/cards/fresh.jpg?teak_retry=1"
    );
    await fail();
    expect(picture()?.src).toBe(card.screenshotUrl);
    expect(refresh).toHaveBeenCalledTimes(1);
    await fail();
    expect(picture()).toBeNull();
    const file = new File(["image"], "cover.jpg", { type: "image/jpeg" });
    const drop = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(drop, "dataTransfer", {
      value: { files: [file], types: ["Files"] },
    });
    await act(() => {
      container.querySelector("[data-no-drop]")?.dispatchEvent(drop);
    });
    expect(drop.defaultPrevented).toBe(true);
    expect(onFile).toHaveBeenCalledWith(file);
  } finally {
    await act(() => root?.close());
    container.remove();
  }
});
