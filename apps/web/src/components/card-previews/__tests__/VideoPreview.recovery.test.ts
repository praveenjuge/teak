import { afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Page } from "@/__tests__/helpers/page";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}

const refreshMediaUrl = mock(() =>
  Promise.resolve({ url: "https://files.teakvault.com/cards/clip-fresh.mp4" })
);
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
transport.onCall(() => refreshMediaUrl());

const { act, openPage } = await import("@/__tests__/helpers/page");
const { Preview } = await import("./views");

let root: Page | undefined;
afterEach(async () => {
  await act(() => root?.close());
  root = undefined;
  document.body.innerHTML = "";
  refreshMediaUrl.mockClear();
});

const render = async () => {
  const container = document.createElement("div");
  document.body.append(container);
  root = openPage(container, transport.client);
  await act(() =>
    root?.show(
      Preview({
        card: {
          fileName: "clip.mp4",
          id: "card_video",
          mimeType: "video/mp4",
          fileUrl: "https://files.teakvault.com/cards/clip.mp4",
          type: "video",
        } as never,
      })
    )
  );
  return container;
};

test.each([
  ["while loading, on its source", "source"],
  ["mid-playback, on the video itself", "video"],
])(
  "a video whose link expired %s asks for a fresh one once",
  async (_when, target) => {
    const container = await render();
    await act(async () => {
      container.querySelector(target)?.dispatchEvent(new Event("error"));
      await Promise.resolve();
    });
    expect(refreshMediaUrl).toHaveBeenCalledTimes(1);
    expect(container.querySelector("source")?.getAttribute("src")).toBe(
      "https://files.teakvault.com/cards/clip-fresh.mp4?teak_retry=1"
    );
  }
);

test("a video whose link expired mid-playback carries on from the same moment", async () => {
  const play = mock(() => Promise.resolve());
  HTMLMediaElement.prototype.play = play;
  const container = await render();
  const old = container.querySelector("video") as HTMLVideoElement;
  Object.defineProperty(old, "currentTime", {
    configurable: true,
    value: 42.5,
    writable: true,
  });
  Object.defineProperty(old, "paused", { configurable: true, value: false });
  await act(async () => {
    old.dispatchEvent(new Event("error"));
    await Promise.resolve();
  });

  const fresh = container.querySelector("video") as HTMLVideoElement;
  expect(fresh).not.toBe(old);
  await act(() => {
    fresh.dispatchEvent(new Event("loadedmetadata"));
  });
  expect(fresh.currentTime).toBe(42.5);
  expect(play).toHaveBeenCalled();

  fresh.currentTime = 3;
  await act(() => {
    fresh.dispatchEvent(new Event("loadedmetadata"));
  });
  expect(fresh.currentTime).toBe(3);
});
