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
const { SelectableGrid } = await import("../SelectableGrid");

interface Write {
  body?: { items?: { cardId: string }[]; operation?: string };
}
let failing: string[] = [];
const writes: { cardIds: string[]; operation?: string }[] = [];
const answer = ({ args }: { args: Record<string, unknown> }) => {
  const { body } = args as Write;
  const cardIds = (body?.items ?? []).map(({ cardId }) => cardId);
  writes.push({ cardIds, operation: body?.operation });
  return Promise.resolve({
    failedIds: cardIds.filter((id) => failing.includes(id)),
    results: cardIds
      .filter((id) => !failing.includes(id))
      .map((cardId) => ({ cardId, status: "success" })),
  });
};

const card = (id: string, extra: Record<string, unknown> = {}) =>
  ({
    id,
    content: id,
    createdAt: 1,
    type: "text",
    updatedAt: 1,
    ...extra,
  }) as never;

const plain = {
  addToFolder: null as { id: string; name: string } | null,
  cards: [card("a"), card("b"), card("c")],
  composerHeight: null,
  folder: null,
  hasMore: false,
  loadingMore: false,
  resetKey: "all",
  view: "library" as "library" | "trash",
};

let root: Root;
const emitted = mock((_event: { _tag: string }) => undefined);
const show = async (props: Partial<typeof plain> = {}) => {
  transport.seed("getCard", null);
  transport.onCall(answer);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(() =>
    root.render(
      <transport.Provider>
        <EffectView
          component={SelectableGrid}
          onEmit={emitted}
          props={{ ...plain, ...props }}
        />
      </transport.Provider>
    )
  );
};
afterEach(async () => {
  await act(() => root.unmount());
  document.body.replaceChildren();
  transport.reset();
  writes.length = 0;
  failing = [];
  emitted.mockClear();
});

const tile = (id: string) =>
  document.querySelector<HTMLElement>(`[data-card-id="${id}"]`)!;
const settle = () =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, 30)));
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
  await settle();
};
const picked = () =>
  [...document.querySelectorAll<HTMLElement>("[data-card-id]")]
    .filter((element) => element.getAttribute("aria-pressed") === "true")
    .map((element) => element.dataset.cardId);
const bar = () => document.querySelector("[aria-live=polite]")?.textContent;

test("X picks a card, a click picks another, and Escape lets them all go", async () => {
  await show();
  await press("a", "x");
  expect(picked()).toEqual(["a"]);
  await act(() => tile("b").click());
  expect(picked()).toEqual(["a", "b"]);
  expect(emitted).not.toHaveBeenCalled();
  await press("b", "Escape");
  expect(picked()).toEqual([]);
  expect(bar()).toBeUndefined();
  await act(() => tile("b").click());
  expect(emitted.mock.calls.map(([event]) => event._tag)).toEqual(["Opened"]);
});

test("select all picks every card shown, and only while picking", async () => {
  await show();
  await press("a", "a", { ctrlKey: true });
  expect(picked()).toEqual([]);
  await press("a", "x");
  await press("a", "a", { ctrlKey: true });
  expect(picked()).toEqual(["a", "b", "c"]);
});

test("a key acts on the picked cards, and those that failed stay picked", async () => {
  await show();
  await press("a", "x");
  await press("a", "a", { ctrlKey: true });
  failing = ["b"];
  await press("a", "e");
  expect(writes).toEqual([{ cardIds: ["a", "b", "c"], operation: "archive" }]);
  expect(picked()).toEqual(["b"]);
  failing = [];
  await press("b", "e");
  expect(writes[1]).toEqual({ cardIds: ["b"], operation: "archive" });
  expect(picked()).toEqual([]);
});

test("adding cards to a folder starts with none picked and says when it ends", async () => {
  await show({ addToFolder: { id: "folder", name: "Reading" } });
  await act(() => tile("a").click());
  await act(() => tile("a").click());
  await act(() => tile("c").click());
  expect(picked()).toEqual(["c"]);
  await press("c", "e");
  expect(writes).toEqual([]);
  await press("c", "Escape");
  expect(emitted.mock.calls.map(([event]) => event)).toEqual([
    { _tag: "LeftFolder", added: false },
  ] as never);
});

test("deleting picked cards from Trash asks first", async () => {
  await show({
    cards: [card("a", { isDeleted: true }), card("b", { isDeleted: true })],
    view: "trash",
  });
  await press("a", "x");
  await press("a", "Delete");
  const dialog = document.querySelector("[role=alertdialog]")!;
  expect(writes).toEqual([]);
  await act(() => [...dialog.querySelectorAll("button")].at(-1)?.click());
  await settle();
  expect(writes).toHaveLength(1);
  expect(picked()).toEqual([]);
});
