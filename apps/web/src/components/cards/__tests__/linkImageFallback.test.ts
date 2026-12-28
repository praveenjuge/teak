import { afterEach, expect, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { Page } from "@/__tests__/helpers/page";
import { V1Failed } from "@/lib/v1Errors";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}

const refreshMediaUrl = mock(() =>
  Effect.fail(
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
const { Preview } = await import("../../card-previews/__tests__/views");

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
      refreshMediaUrl.mockClear();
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

it.live(
  "a link whose screenshot is too plain to show keeps asking for its image",
  () =>
    Effect.gen(function* () {
      const container = document.createElement("div");
      document.body.append(container);
      root = openPage(container, transport.client);
      yield* act(() =>
        root?.show(
          draw(CardTile, {
            card: { ...(card as object), screenshotLowDetail: true } as never,
            isPriority: false,
            marked: true,
            sizes: "",
          })
        )
      );
      const img = () => container.querySelector("img");
      yield* act(() =>
        Effect.gen(function* () {
          img()?.dispatchEvent(new Event("error"));
          yield* transport.settle();
        })
      );
      expect(img()?.getAttribute("src")).toBe(IMAGE);
      expect(img()?.hasAttribute("data-broken")).toBe(true);

      yield* act(() =>
        Effect.gen(function* () {
          window.dispatchEvent(new Event("online"));
          yield* transport.settle();
        })
      );
      expect(refreshMediaUrl).toHaveBeenCalledTimes(2);

      img()?.dispatchEvent(new Event("load"));
      expect(img()?.hasAttribute("data-broken")).toBe(false);
      expect(img()?.hasAttribute("data-loaded")).toBe(true);
      img()?.dispatchEvent(new Event("error"));
      expect(img()?.hasAttribute("data-loaded")).toBe(false);
    })
);

it.live(
  "an open link whose image refresh got no answer shows its screenshot at once",
  () =>
    Effect.gen(function* () {
      const container = document.createElement("div");
      document.body.append(container);
      root = openPage(container, transport.client);
      yield* act(() => root?.show(Preview({ card })));
      const sources = () =>
        [...container.querySelectorAll("img")].map((image) =>
          image.getAttribute("src")
        );
      expect(sources()).toContain(IMAGE);

      yield* act(() =>
        Effect.gen(function* () {
          container
            .querySelector(`img[src="${IMAGE}"]`)
            ?.dispatchEvent(new Event("error"));
          yield* transport.settle();
        })
      );
      expect(refreshMediaUrl).toHaveBeenCalledTimes(1);
      expect(sources()).toContain(SCREENSHOT);
      expect(sources()).not.toContain(IMAGE);
    })
);
