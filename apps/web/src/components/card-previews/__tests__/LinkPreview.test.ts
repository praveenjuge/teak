import { afterAll, expect, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { Page } from "@/__tests__/helpers/page";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
const { act, openPage, renderHtml } = await import("@/__tests__/helpers/page");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const { Preview } = await import("./views");
afterAll(() => GlobalRegistrator.unregister());

it.live(
  "a preview retries expired media once, falls back to a screenshot and accepts a replacement",
  () =>
    Effect.gen(function* () {
      const transport = yield* Effect.promise(() => createAppTransport());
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
      const container = document.body.appendChild(
        document.createElement("div")
      );
      container.innerHTML = renderHtml(view, transport.client);
      let root: Page | undefined;
      const picture = () =>
        container.querySelector<HTMLImageElement>("img[alt]:not([alt=''])");
      const fail = () =>
        act(() =>
          Effect.gen(function* () {
            picture()?.dispatchEvent(new Event("error"));
            yield* Effect.promise(() => Promise.resolve());
          })
        );
      yield* Effect.gen(function* () {
        expect(container.querySelector("a")?.href).toBe(card.url);
        expect(picture()?.src).toBe(card.linkPreviewImageUrl);
        yield* act(() => {
          root = openPage(container, transport.client, view);
        });
        yield* fail();
        expect(picture()?.src).toBe(
          "https://files.teakvault.com/cards/fresh.jpg?teak_retry=1"
        );
        yield* fail();
        expect(picture()?.src).toBe(card.screenshotUrl);
        expect(refresh).toHaveBeenCalledTimes(1);
        yield* fail();
        expect(picture()).toBeNull();
        const file = new File(["image"], "cover.jpg", { type: "image/jpeg" });
        const drop = new Event("drop", { bubbles: true, cancelable: true });
        Object.defineProperty(drop, "dataTransfer", {
          value: { files: [file], types: ["Files"] },
        });
        yield* act(() => {
          container.querySelector("[data-no-drop]")?.dispatchEvent(drop);
        });
        expect(drop.defaultPrevented).toBe(true);
        expect(onFile).toHaveBeenCalledWith(file);
      }).pipe(
        Effect.ensuring(
          Effect.gen(function* () {
            yield* act(() => root?.close());
            container.remove();
          })
        )
      );
    })
);
