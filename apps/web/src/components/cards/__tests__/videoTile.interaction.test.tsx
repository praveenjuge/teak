import { afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Root } from "react-dom/client";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { EffectView } = await import("@/__tests__/helpers/EffectView");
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

let root: Root | undefined;
afterEach(async () => {
  await act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

const settle = () =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));

async function renderTile(card: object) {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(() =>
    root?.render(
      <transport.Provider>
        <EffectView
          component={CardTile}
          props={{
            card: card as never,
            isPriority: false,
            marked: true,
            sizes: "",
          }}
        />
      </transport.Provider>
    )
  );
  await settle();
  const tile = container
    .querySelector("img")
    ?.closest<HTMLElement>("[style*='aspect-ratio']");
  if (!tile) {
    throw new Error("The video has no tile");
  }
  return { container, tile };
}

test("a video plays, muted, while the mouse is over it, and leaves the page a while after", async () => {
  const play = mock(() => Promise.resolve());
  const pause = mock();
  HTMLVideoElement.prototype.play = play as never;
  HTMLVideoElement.prototype.pause = pause;
  const { container, tile } = await renderTile(video);
  expect(container.querySelector("video")).toBeNull();

  tile.dispatchEvent(new MouseEvent("mouseenter"));
  await settle();
  const player = container.querySelector("video");
  expect(player?.getAttribute("src")).toBe(video.fileUrl);
  expect(player?.muted).toBe(true);
  expect(play).toHaveBeenCalledTimes(1);
  expect(container.textContent).toBe("0:17");

  tile.dispatchEvent(new MouseEvent("mouseleave"));
  await settle();
  expect(pause).toHaveBeenCalled();
  expect(container.querySelector("video")).not.toBeNull();
  await act(
    () =>
      new Promise<void>((resolve) =>
        setTimeout(resolve, HOVER_VIDEO_RELEASE_MS + 50)
      )
  );
  expect(container.querySelector("video")).toBeNull();
});

test("a video with a strip of frames scrubs under the mouse, not under a finger", async () => {
  const strip = `${FILES}/strip.jpg`;
  const { container, tile } = await renderTile({
    ...video,
    videoScrub: { frameHeight: 90, frames: 10, frameWidth: 160, url: strip },
  });
  tile.getBoundingClientRect = () => ({ left: 0, width: 200 }) as DOMRect;
  const move = async (type: string, clientX: number, pointerType = "mouse") => {
    tile.dispatchEvent(new PointerEvent(type, { clientX, pointerType }));
    await settle();
  };
  const sprite = () =>
    container.querySelector<HTMLImageElement>(`img[src="${strip}"]`);

  await move("pointerenter", 10, "touch");
  expect(sprite()).toBeNull();

  await move("pointerenter", 10);
  expect(sprite()?.className).toContain("opacity-0");
  sprite()?.dispatchEvent(new Event("load"));
  await move("pointermove", 100);
  expect(sprite()?.className).not.toContain("opacity-0");
  expect(sprite()?.style.left).toBe("-500%");
  expect(container.textContent).toBe("0:17");

  await move("pointerleave", 0);
  expect(sprite()?.className).toContain("opacity-0");
  expect(container.textContent).toBe("");
});
