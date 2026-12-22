import { afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Page } from "@/__tests__/helpers/page";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}

const refreshMediaUrl = mock(() => Promise.reject(new Error("expired")));
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
transport.onCall(() => refreshMediaUrl());

const { act, openPage, draw } = await import("@/__tests__/helpers/page");
const { CardTile } = await import("../CardTile");

const IMAGE = "https://files.teakvault.com/cards/og.jpg";
const SCREENSHOT = "https://files.teakvault.com/cards/screenshot.jpg";
const card = {
  id: "card_1",
  content: "",
  linkPreviewImageUrl: IMAGE,
  linkPreviewStatus: "success",
  linkPreviewTitle: "A story",
  screenshotUrl: SCREENSHOT,
  type: "link",
  url: "https://example.com/story",
} as never;

let root: Page | undefined;
afterEach(async () => {
  await act(() => root?.close());
  root = undefined;
  document.body.innerHTML = "";
});

test("a link's image that won't load, even after a fresh URL, falls back to its screenshot", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  root = openPage(container, transport.client);
  await act(() =>
    root?.show(
      draw(CardTile, { card, isPriority: false, marked: true, sizes: "" })
    )
  );
  const img = () => container.querySelector("img");
  expect(img()?.getAttribute("src")).toBe(IMAGE);

  await act(async () => {
    img()?.dispatchEvent(new Event("error"));
    await Promise.resolve();
  });

  expect(refreshMediaUrl).toHaveBeenCalledTimes(1);
  expect(img()?.getAttribute("src")).toBe(SCREENSHOT);
});
