import { afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it, runTest } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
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
afterEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* act(() => root?.close());
      root = undefined;
      document.body.innerHTML = "";
      refreshMediaUrl.mockClear();
    })
  )
);

const render = Effect.fnUntraced(function* () {
  const container = document.createElement("div");
  document.body.append(container);
  root = openPage(container, transport.client);
  yield* act(() =>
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
});

test.each([
  ["while loading, on its source", "source"],
  ["mid-playback, on the video itself", "video"],
])("a video whose link expired %s asks for a fresh one once", (_when, target) =>
  runTest(
    Effect.scoped(
      Effect.gen(function* () {
        const container = yield* render();
        yield* act(() =>
          Effect.gen(function* () {
            container.querySelector(target)?.dispatchEvent(new Event("error"));
            yield* Effect.promise(() => Promise.resolve());
          })
        );
        expect(refreshMediaUrl).toHaveBeenCalledTimes(1);
        expect(container.querySelector("source")?.getAttribute("src")).toBe(
          "https://files.teakvault.com/cards/clip-fresh.mp4?teak_retry=1"
        );
      })
    )
  )
);

it.live(
  "a video whose link expired mid-playback carries on from the same moment",
  () =>
    Effect.gen(function* () {
      const play = mock(() => Promise.resolve());
      HTMLMediaElement.prototype.play = play;
      const container = yield* render();
      const old = container.querySelector("video") as HTMLVideoElement;
      Object.defineProperty(old, "currentTime", {
        configurable: true,
        value: 42.5,
        writable: true,
      });
      Object.defineProperty(old, "paused", {
        configurable: true,
        value: false,
      });
      yield* act(() =>
        Effect.gen(function* () {
          old.dispatchEvent(new Event("error"));
          yield* Effect.promise(() => Promise.resolve());
        })
      );

      const fresh = container.querySelector("video") as HTMLVideoElement;
      expect(fresh).not.toBe(old);
      yield* act(() => {
        fresh.dispatchEvent(new Event("loadedmetadata"));
      });
      expect(fresh.currentTime).toBe(42.5);
      expect(play).toHaveBeenCalled();

      fresh.currentTime = 3;
      yield* act(() => {
        fresh.dispatchEvent(new Event("loadedmetadata"));
      });
      expect(fresh.currentTime).toBe(3);
    })
);
