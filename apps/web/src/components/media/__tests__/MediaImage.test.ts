import { afterEach, expect, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { Page } from "@/__tests__/helpers/page";
import { V1Failed, V1Refusal } from "@/lib/v1Errors";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}

const FRESH = "https://files.teakvault.com/__images/v1/grid/u/c/a.jpg?sig=new";
const refresh = mock(
  (_args: Record<string, unknown>): Effect.Effect<{ url: string }, unknown> =>
    Effect.succeed({ url: FRESH })
);
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
transport.onCall((call) => refresh(call.args));

const { act, openPage, draw } = await import("@/__tests__/helpers/page");
const { MediaImage } = await import("../MediaImage");

const EXPIRED =
  "https://files.teakvault.com/__images/v1/grid/u/c/a.jpg?sig=old";
let root: Page | undefined;

afterEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* act(() => root?.close());
      root = undefined;
      document.body.innerHTML = "";
      refresh.mockClear();
    })
  )
);

const renderImage = Effect.fnUntraced(function* () {
  const container = document.createElement("div");
  document.body.append(container);
  root = openPage(container, transport.client);
  yield* act(() =>
    root?.show(
      draw(MediaImage, {
        alt: "A fern",
        cardId: "card_1",
        class: "",
        height: 10,
        lazy: false,
        src: EXPIRED,
        width: 10,
      })
    )
  );
  return container;
});

const failToLoad = (container: HTMLElement) =>
  act(() =>
    Effect.gen(function* () {
      container.querySelector("img")?.dispatchEvent(new Event("error"));
      yield* Effect.promise(() => Promise.resolve());
    })
  );

it.live(
  "an expired image asks once for a fresh URL of the same rendition",
  () =>
    Effect.gen(function* () {
      const container = yield* renderImage();
      yield* failToLoad(container);

      expect(refresh.mock.calls[0]?.[0]).toEqual({
        body: { rendition: "grid", url: EXPIRED },
        params: { cardId: "card_1" },
      });
      const image = container.querySelector("img");
      expect(image?.getAttribute("src")).toBe(`${FRESH}&teak_retry=1`);
    })
);

it.live("an image that still fails after the fresh URL goes blank", () =>
  Effect.gen(function* () {
    const container = yield* renderImage();
    yield* failToLoad(container);
    yield* failToLoad(container);

    expect(refresh).toHaveBeenCalledTimes(1);
    expect(container.querySelector("img")).toBeNull();
  })
);

it.live(
  "an image whose refresh got no answer asks again once the connection is back",
  () =>
    Effect.gen(function* () {
      refresh.mockImplementationOnce(() =>
        Effect.fail(
          new V1Failed({
            cause: new TypeError("Failed to fetch"),
            message: "Failed to fetch",
            operationId: "refreshCardMediaUrl",
          })
        )
      );
      const container = yield* renderImage();
      yield* failToLoad(container);
      yield* act(() => transport.settle());
      expect(refresh).toHaveBeenCalledTimes(1);

      yield* act(() =>
        Effect.gen(function* () {
          window.dispatchEvent(new Event("online"));
          yield* transport.settle();
        })
      );

      expect(refresh).toHaveBeenCalledTimes(2);
      expect(container.querySelector("img")?.getAttribute("src")).toBe(
        `${FRESH}&teak_retry=1`
      );
    })
);

it.live("an image Teak refuses a fresh URL for goes blank at once", () =>
  Effect.gen(function* () {
    refresh.mockImplementationOnce(() =>
      Effect.fail(
        new V1Refusal({
          code: "INVALID_INPUT",
          details: {},
          message: "File does not belong to the specified card",
          operationId: "refreshCardMediaUrl",
          status: 400,
        })
      )
    );
    const container = yield* renderImage();
    yield* failToLoad(container);
    yield* act(() => transport.settle());

    expect(refresh).toHaveBeenCalledTimes(1);
    expect(container.querySelector("img")).toBeNull();
  })
);
