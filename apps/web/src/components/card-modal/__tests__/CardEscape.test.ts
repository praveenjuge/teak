import { afterEach, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
const { CardEscape } = await import("../CardEscape");
const { act, draw, openPage } = await import("@/__tests__/helpers/page");

let page: ReturnType<typeof openPage> | undefined;
afterEach(async () => {
  await act(() => page?.close());
  document.body.innerHTML = "";
});

const start = async (open: boolean, dialog = "data-card-dialog") => {
  let closed = 0;
  document.body.innerHTML = `<div id="page"></div><div data-card-frame ${dialog}>Card</div><input />`;
  await act(() => {
    page = openPage(document.querySelector("#page") as Element);
    page.show(
      draw(CardEscape, { open }, () => {
        closed += 1;
      })
    );
  });
  await act(() => undefined);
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
};

test("an Escape nothing took closes the card, in its dialog or with no focus", async () => {
  const { closed, frame, press } = await start(true);
  await press(document.body);
  await press(frame);
  expect(closed()).toBe(2);
});

test("leaves one something else took, one elsewhere, and other keys", async () => {
  const { closed, frame, press } = await start(true);
  await press(document.querySelector("input") as Element);
  await press(frame, { key: "a" });
  await press(frame, { isComposing: true });
  frame.addEventListener("keydown", (event) => event.preventDefault());
  await press(frame);
  expect(closed()).toBe(0);
});

test("takes every Escape while only the outline shows", async () => {
  const { closed, frame, press } = await start(true, "");
  let heard = false;
  frame.addEventListener("keydown", () => {
    heard = true;
  });
  await press(frame);
  expect(closed()).toBe(1);
  expect(heard).toBe(false);
});

test("does nothing with no card open", async () => {
  const { closed, press } = await start(false);
  await press(document.body);
  expect(closed()).toBe(0);
});
