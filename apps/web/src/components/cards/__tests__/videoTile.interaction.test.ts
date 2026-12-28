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
const { act, openPage, draw } = await import("@/__tests__/helpers/page");
const { CardTile } = await import("../CardTile");
const { HOVER_VIDEO_RELEASE_MS } = await import("../tileVideo");

const FILES = "https://files.teakvault.com/cards";
const video = {
  content: "",
  fileDuration: 17,
  fileUrl: `${FILES}/clip.mp4`,
  id: "card_1",
  thumbnailUrl: `${FILES}/still.jpg`,
  type: "video",
};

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

const settle = () => act(() => Effect.sleep(20));

const renderTile = Effect.fnUntraced(function* (card: object) {
  const container = document.createElement("div");
  document.body.append(container);
  root = openPage(container, transport.client);
  yield* act(() =>
    root?.show(
      draw(CardTile, {
        card: card as never,
        isPriority: false,
        marked: true,
        sizes: "",
      })
    )
  );
  yield* settle();
  const tile = container
    .querySelector("img")
    ?.closest<HTMLElement>("[style*='aspect-ratio']");
  if (!tile) {
    throw new Error("The video has no tile");
  }
  return { container, tile };
});

it.live(
  "a video plays, muted, while the mouse is over it, and leaves the page a while after",
  () =>
    Effect.gen(function* () {
      const play = mock(() => Promise.resolve());
      const pause = mock();
      HTMLVideoElement.prototype.play = play as never;
      HTMLVideoElement.prototype.pause = pause;
      const { container, tile } = yield* renderTile(video);
      expect(container.querySelector("video")).toBeNull();

      tile.dispatchEvent(new MouseEvent("mouseenter"));
      yield* settle();
      const player = container.querySelector("video");
      expect(player?.getAttribute("src")).toBe(video.fileUrl);
      expect(player?.muted).toBe(true);
      expect(play).toHaveBeenCalledTimes(1);
      expect(container.textContent).toBe("0:17");

      tile.dispatchEvent(new MouseEvent("mouseleave"));
      yield* settle();
      expect(pause).toHaveBeenCalled();
      expect(container.querySelector("video")).not.toBeNull();
      yield* act(() => Effect.sleep(HOVER_VIDEO_RELEASE_MS + 50));
      expect(container.querySelector("video")).toBeNull();
    })
);

it.live(
  "a video with a strip of frames scrubs under the mouse, not under a finger",
  () =>
    Effect.gen(function* () {
      const strip = `${FILES}/strip.jpg`;
      const { container, tile } = yield* renderTile({
        ...video,
        videoScrub: {
          frameHeight: 90,
          frames: 10,
          frameWidth: 160,
          url: strip,
        },
      });
      tile.getBoundingClientRect = () => ({ left: 0, width: 200 }) as DOMRect;
      const move = Effect.fnUntraced(function* (
        type: string,
        clientX: number,
        pointerType = "mouse"
      ) {
        tile.dispatchEvent(new PointerEvent(type, { clientX, pointerType }));
        yield* settle();
      });
      const sprite = () =>
        container.querySelector<HTMLImageElement>(`img[src="${strip}"]`);

      yield* move("pointerenter", 10, "touch");
      expect(sprite()).toBeNull();

      yield* move("pointerenter", 10);
      expect(sprite()?.className).toContain("see-through");
      sprite()?.dispatchEvent(new Event("load"));
      yield* move("pointermove", 100);
      expect(sprite()?.className).not.toContain("see-through");
      expect(sprite()?.style.left).toBe("-500%");
      expect(container.textContent).toBe("0:17");

      yield* move("pointerleave", 0);
      expect(sprite()?.className).toContain("see-through");
      expect(container.textContent).toBe("");
    })
);
