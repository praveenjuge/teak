import { afterEach, expect } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
const { CardEscape } = await import("../CardEscape");
const { act, draw, openPage } = await import("@/__tests__/helpers/page");

let page: ReturnType<typeof openPage> | undefined;
afterEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* act(() => page?.close());
      document.body.innerHTML = "";
    })
  )
);

const start = Effect.fnUntraced(function* (
  open: boolean,
  dialog = "data-card-dialog"
) {
  let closed = 0;
  document.body.innerHTML = `<div id="page"></div><div data-card-frame ${dialog}>Card</div><input />`;
  yield* act(() => {
    page = openPage(document.querySelector("#page") as Element);
    page.show(
      draw(CardEscape, { open }, () => {
        closed += 1;
      })
    );
  });
  yield* act(() => undefined);
  const press = (target: Element, init: KeyboardEventInit = {}) =>
    act(() => {
      target.dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          key: "Escape",
          ...init,
        })
      );
    });
  const frame = document.querySelector("[data-card-frame]") as Element;
  return { closed: () => closed, frame, press };
});

it.live(
  "an Escape nothing took closes the card, in its dialog or with no focus",
  () =>
    Effect.gen(function* () {
      const { closed, frame, press } = yield* start(true);
      yield* press(document.body);
      yield* press(frame);
      expect(closed()).toBe(2);
    })
);

it.live("leaves one something else took, one elsewhere, and other keys", () =>
  Effect.gen(function* () {
    const { closed, frame, press } = yield* start(true);
    yield* press(document.querySelector("input") as Element);
    yield* press(frame, { key: "a" });
    yield* press(frame, { isComposing: true });
    frame.addEventListener("keydown", (event) => event.preventDefault());
    yield* press(frame);
    expect(closed()).toBe(0);
  })
);

it.live("takes every Escape while only the outline shows", () =>
  Effect.gen(function* () {
    const { closed, frame, press } = yield* start(true, "");
    let heard = false;
    frame.addEventListener("keydown", () => {
      heard = true;
    });
    yield* press(frame);
    expect(closed()).toBe(1);
    expect(heard).toBe(false);
  })
);

it.live("does nothing with no card open", () =>
  Effect.gen(function* () {
    const { closed, press } = yield* start(false);
    yield* press(document.body);
    expect(closed()).toBe(0);
  })
);
