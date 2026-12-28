import { afterEach, expect, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { Page } from "@/__tests__/helpers/page";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}

const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const { act, openPage } = await import("@/__tests__/helpers/page");
const { Preview } = await import("./views");

let root: Page | undefined;
afterEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* act(() => root?.close());
      root = undefined;
      document.body.innerHTML = "";
    })
  )
);

const render = Effect.fnUntraced(function* (card: object) {
  const container = document.createElement("div");
  document.body.append(container);
  root = openPage(container, transport.client);
  yield* act(() => root?.show(Preview({ card: card as never })));
});

const large = () => document.querySelector("[role=dialog][data-open]");
const click = (element: Element | null | undefined) =>
  act(() => {
    (element as HTMLElement | null)?.click();
  });
const enlarge = () =>
  click(document.querySelector("button[aria-haspopup=dialog]"));

it.live.each([
  ["an image", { fileName: "lily.png", mimeType: "image/png", type: "image" }],
  ["a GIF", { fileName: "loop.gif", mimeType: "image/gif", type: "video" }],
])("%s opens over the window and closes on a click", ([, card]) =>
  Effect.gen(function* () {
    const src = "https://files.teakvault.com/cards/file";
    yield* render({ ...card, fileUrl: src, id: "card_1" });
    expect(large()).toBeNull();
    yield* enlarge();
    expect(large()?.getAttribute("aria-label")).toBe(card.fileName);
    const picture = large()?.querySelector("img");
    expect(picture?.getAttribute("src")).toBe(src);
    yield* click(picture);
    expect(large()).toBeNull();
  })
);

it.live("a video plays on from the same moment, there and back", () =>
  Effect.gen(function* () {
    const played = mock((_video: HTMLMediaElement) => undefined);
    HTMLMediaElement.prototype.play = function play() {
      played(this);
      return Promise.resolve();
    };
    yield* render({
      fileName: "clip.mov",
      fileUrl: "https://files.teakvault.com/cards/clip.mov",
      id: "card_1",
      mimeType: "video/quicktime",
      type: "video",
    });
    const small = document.querySelector("video") as HTMLVideoElement;
    const pause = mock(() => undefined);
    small.pause = pause;
    small.currentTime = 12;
    small.muted = true;
    // A browser skips a .mov that says what it is.
    expect(small.querySelector("source")?.hasAttribute("type")).toBe(false);
    yield* enlarge();
    expect(pause).toHaveBeenCalledTimes(1);

    const video = large()?.querySelector("video") as HTMLVideoElement;
    yield* act(() => {
      video.dispatchEvent(new Event("loadedmetadata"));
    });
    expect(video.currentTime).toBe(12);
    expect(video.muted).toBe(true);
    expect(played).toHaveBeenLastCalledWith(video);

    video.currentTime = 20;
    video.muted = false;
    Object.defineProperty(video, "paused", { value: false });
    yield* click(large()?.querySelector("button"));
    expect(large()).toBeNull();
    expect(small.currentTime).toBe(20);
    expect(small.muted).toBe(false);
    expect(played).toHaveBeenLastCalledWith(small);
  })
);
