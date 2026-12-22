import { afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { Page } from "@/__tests__/helpers/page";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
const { act, openPage, draw } = await import("@/__tests__/helpers/page");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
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

let root: Page;
const emitted = mock((_event: { _tag: string }) => undefined);
const show = (ids: string[]) =>
  act(() => root.show(draw(PinnedStrip, { cards: ids.map(card) }, emitted)));
const mount = async (ids: string[]) => {
  transport.seed("getCard", null);
  transport.onCall(() => Promise.resolve(null));
  root = openPage(
    document.body.appendChild(document.createElement("div")),
    transport.client
  );
  await show(ids);
};
afterEach(async () => {
  await act(() => root.close());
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

test("an unpinned card passes the focus on, and takes it in the grid once the row is gone", async () => {
  await mount(["a", "b", "c"]);
  const grid = document.body.appendChild(document.createElement("div"));
  grid.dataset.slot = "card-grid";
  // The header's closed menu stays in the page, and holds nothing up.
  const closed = document.body.appendChild(document.createElement("div"));
  closed.setAttribute("role", "menu");
  const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 60));
  await act(() => tile("b").focus());
  await show(["a", "c"]);
  await settle();
  expect(document.activeElement).toBe(tile("c"));
  await show(["a"]);
  await settle();
  expect(document.activeElement).toBe(tile("a"));
  grid.innerHTML = '<div data-card-id="a" tabindex="-1"></div>';
  await show([]);
  await settle();
  expect(document.activeElement).toBe(grid.firstElementChild);
});

test("a card that leaves the row while the focus is elsewhere leaves it there", async () => {
  await mount(["a", "b"]);
  const field = document.body.appendChild(document.createElement("input"));
  await act(() => tile("a").focus());
  await act(() => field.focus());
  await show(["b"]);
  await new Promise<void>((resolve) => setTimeout(resolve, 60));
  expect(document.activeElement).toBe(field);
});
