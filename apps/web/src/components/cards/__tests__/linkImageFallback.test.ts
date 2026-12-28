import { afterEach, expect, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/effect-test";
import { Effect } from "effect";
import type { Page } from "@/__tests__/helpers/page";
import { V1Failed } from "@/lib/v1Errors";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}

const refreshMediaUrl = mock(() =>
  Promise.reject(
    new V1Failed({
      cause: new TypeError("Failed to fetch"),
      message: "Failed to fetch",
      operationId: "refreshCardMediaUrl",
    })
  )
);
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
afterEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* act(() => root?.close());
      root = undefined;
      document.body.innerHTML = "";
    })
  )
);

it.live(
  "a link's image that won't load, even after a fresh URL, falls back to its screenshot",
  () =>
    Effect.gen(function* () {
      const container = document.createElement("div");
      document.body.append(container);
      root = openPage(container, transport.client);
      yield* act(() =>
        root?.show(
          draw(CardTile, { card, isPriority: false, marked: true, sizes: "" })
        )
      );
      const img = () => container.querySelector("img");
      expect(img()?.getAttribute("src")).toBe(IMAGE);

      yield* act(() =>
        Effect.gen(function* () {
          img()?.dispatchEvent(new Event("error"));
          yield* transport.settle();
        })
      );

      expect(refreshMediaUrl).toHaveBeenCalledTimes(1);
      expect(img()?.getAttribute("src")).toBe(SCREENSHOT);
    })
);
