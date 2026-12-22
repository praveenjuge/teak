import { afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Root } from "react-dom/client";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const { EffectView } = await import("@/__tests__/helpers/EffectView");
const { PinnedStrip } = await import("../PinnedStrip");

const card = (id: string) =>
  ({
    id,
    content: id,
    createdAt: 1,
    isPinned: true,
    type: "text",
    updatedAt: 1,
  }) as never;

let root: Root;
const emitted = mock((_event: { _tag: string }) => undefined);
const show = (ids: string[]) =>
  act(() =>
    root.render(
      <transport.Provider>
        <EffectView
          component={PinnedStrip}
          onEmit={emitted}
          props={{ cards: ids.map(card) }}
        />
      </transport.Provider>
    )
  );
const mount = async (ids: string[]) => {
  transport.seed("getCard", null);
  transport.onCall(() => Promise.resolve(null));
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await show(ids);
};
afterEach(async () => {
  await act(() => root.unmount());
  document.body.replaceChildren();
  transport.reset();
  emitted.mockClear();
});

const tile = (id: string) =>
  document.querySelector<HTMLElement>(`[data-card-id="${id}"]`)!;
const press = async (id: string, key: string, init: KeyboardEventInit = {}) => {
  await act(() => {
    tile(id).focus();
    tile(id).dispatchEvent(
      new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        key,
        ...init,
      })
    );
  });
  await act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));
};
const orders = () =>
  transport.calls
    .filter(({ path }) => path === "reorderPinnedCards")
    .map(({ args }) => (args.body as { cardIds: string[] }).cardIds);

test("Alt with an arrow moves the focused card, says where, and keeps its focus", async () => {
  await mount(["a", "b", "c"]);
  await press("a", "ArrowLeft", { altKey: true });
  expect(orders()).toEqual([]);
  await press("a", "ArrowRight", { altKey: true });
  expect(orders()).toEqual([["b", "a", "c"]]);
  expect(document.querySelector("[role=status]")?.textContent).toBe(
    "Moved to position 2 of 3."
  );
  await show(["b", "a", "c"]);
  expect(document.activeElement).toBe(tile("a"));
});

test("cards open and act, but can't be picked", async () => {
  await mount(["a", "b"]);
  await press("a", "x");
  expect(document.querySelector('[aria-pressed="true"]')).toBeNull();
  await press("a", "t");
  await act(() => tile("b").click());
  expect(emitted.mock.calls.map(([event]) => event._tag)).toEqual([
    "EditedTags",
    "Opened",
  ]);
  await press("a", "p");
  expect(transport.calls.at(-1)).toMatchObject({
    args: { body: { isPinned: false }, params: { cardId: "a" } },
    path: "setCardPinned",
  });
});
