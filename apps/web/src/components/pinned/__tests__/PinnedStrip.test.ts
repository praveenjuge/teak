import { afterEach, expect, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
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
const mount = Effect.fnUntraced(function* (ids: string[]) {
  transport.seed("getCard", null);
  transport.onCall(() => Effect.succeed(null));
  root = openPage(
    document.body.appendChild(document.createElement("div")),
    transport.client
  );
  yield* show(ids);
});
afterEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* act(() => root.close());
      document.body.replaceChildren();
      transport.reset();
      emitted.mockClear();
    })
  )
);

const tile = (id: string) =>
  document.querySelector<HTMLElement>(`[data-card-id="${id}"]`)!;
const press = Effect.fnUntraced(function* (
  id: string,
  key: string,
  init: KeyboardEventInit = {}
) {
  yield* act(() => {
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
  yield* act(() => Effect.sleep(20));
});
const orders = () =>
  transport.calls
    .filter(({ path }) => path === "reorderPinnedCards")
    .map(({ args }) => (args.body as { cardIds: string[] }).cardIds);

it.live(
  "Alt with an arrow moves the focused card, says where, and keeps its focus",
  () =>
    Effect.gen(function* () {
      yield* mount(["a", "b", "c"]);
      yield* press("a", "ArrowLeft", { altKey: true });
      expect(orders()).toEqual([]);
      yield* press("a", "ArrowRight", { altKey: true });
      expect(orders()).toEqual([["b", "a", "c"]]);
      expect(document.querySelector("[role=status]")?.textContent).toBe(
        "Moved to position 2 of 3."
      );
      yield* show(["b", "a", "c"]);
      expect(document.activeElement).toBe(tile("a"));
    })
);

it.live("cards open and act, but can't be picked", () =>
  Effect.gen(function* () {
    yield* mount(["a", "b"]);
    yield* press("a", "x");
    expect(document.querySelector('[aria-pressed="true"]')).toBeNull();
    yield* press("a", "t");
    yield* act(() => tile("b").click());
    expect(emitted.mock.calls.map(([event]) => event._tag)).toEqual([
      "EditedTags",
      "Opened",
    ]);
    yield* press("a", "p");
    expect(transport.calls.at(-1)).toMatchObject({
      args: { body: { isPinned: false }, params: { cardId: "a" } },
      path: "setCardPinned",
    });
  })
);

it.live(
  "an unpinned card passes the focus on, and takes it in the grid once the row is gone",
  () =>
    Effect.gen(function* () {
      yield* mount(["a", "b", "c"]);
      const grid = document.body.appendChild(document.createElement("div"));
      grid.dataset.slot = "card-grid";
      // The header's closed menu stays in the page, and holds nothing up.
      const closed = document.body.appendChild(document.createElement("div"));
      closed.setAttribute("role", "menu");
      const settle = () => Effect.sleep(60);
      yield* act(() => tile("b").focus());
      yield* show(["a", "c"]);
      yield* settle();
      expect(document.activeElement).toBe(tile("c"));
      yield* show(["a"]);
      yield* settle();
      expect(document.activeElement).toBe(tile("a"));
      grid.innerHTML = '<div data-card-id="a" tabindex="-1"></div>';
      yield* show([]);
      yield* settle();
      expect(document.activeElement).toBe(grid.firstElementChild);
    })
);

it.live(
  "a card that leaves the row while the focus is elsewhere leaves it there",
  () =>
    Effect.gen(function* () {
      yield* mount(["a", "b"]);
      const field = document.body.appendChild(document.createElement("input"));
      yield* act(() => tile("a").focus());
      yield* act(() => field.focus());
      yield* show(["b"]);
      yield* Effect.sleep(60);
      expect(document.activeElement).toBe(field);
    })
);
