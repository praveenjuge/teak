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
  openId: null as string | null,
  resetKey: "all",
  view: "library" as "library" | "trash",
};

let root: Page;
const emitted = mock((_event: { _tag: string }) => undefined);
const show = Effect.fnUntraced(function* (props: Partial<typeof plain> = {}) {
  transport.seed("getCard", null);
  transport.onCall(answer);
  root = openPage(
    document.body.appendChild(document.createElement("div")),
    transport.client
  );
  yield* act(() =>
    root.show(draw(SelectableGrid, { ...plain, ...props }, emitted))
  );
});
afterEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* act(() => root.close());
      document.body.replaceChildren();
      transport.reset();
      writes.length = 0;
      failing = [];
      emitted.mockClear();
    })
  )
);

const tile = (id: string) =>
  document.querySelector<HTMLElement>(`[data-card-id="${id}"]`)!;
const settle = () => act(() => Effect.sleep(30));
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
  yield* settle();
});
const picked = () =>
  [...document.querySelectorAll<HTMLElement>("[data-card-id]")]
    .filter((element) => element.getAttribute("aria-pressed") === "true")
    .map((element) => element.dataset.cardId);
const bar = () => document.querySelector("[aria-live=polite]")?.textContent;

it.live(
  "X picks a card, a click picks another, and Escape lets them all go",
  () =>
    Effect.gen(function* () {
      yield* show();
      yield* press("a", "x");
      expect(picked()).toEqual(["a"]);
      yield* act(() => tile("b").click());
      expect(picked()).toEqual(["a", "b"]);
      expect(emitted).not.toHaveBeenCalled();
      yield* press("b", "Escape");
      expect(picked()).toEqual([]);
      expect(bar()).toBeUndefined();
      yield* act(() => tile("b").click());
      expect(emitted.mock.calls.map(([event]) => event._tag)).toEqual([
        "Opened",
      ]);
    })
);

it.live("the open card's tile says so, and only that one", () =>
  Effect.gen(function* () {
    yield* show({ openId: "b" });
    const open = [
      ...document.querySelectorAll<HTMLElement>("[aria-current=true]"),
    ];
    expect(open.map(({ dataset }) => dataset.cardId)).toEqual(["b"]);
    expect(picked()).toEqual([]);
  })
);

it.live("select all picks every card shown, and only while picking", () =>
  Effect.gen(function* () {
    yield* show();
    yield* press("a", "a", { ctrlKey: true });
    expect(picked()).toEqual([]);
    yield* press("a", "x");
    yield* press("a", "a", { ctrlKey: true });
    expect(picked()).toEqual(["a", "b", "c"]);
  })
);

it.live(
  "a key acts on the picked cards, and those that failed stay picked",
  () =>
    Effect.gen(function* () {
      yield* show();
      yield* press("a", "x");
      yield* press("a", "a", { ctrlKey: true });
      failing = ["b"];
      yield* press("a", "e");
      expect(writes).toEqual([
        { cardIds: ["a", "b", "c"], operation: "archive" },
      ]);
      expect(picked()).toEqual(["b"]);
      failing = [];
      yield* press("b", "e");
      expect(writes[1]).toEqual({ cardIds: ["b"], operation: "archive" });
      expect(picked()).toEqual([]);
    })
);

it.live(
  "adding cards to a folder starts with none picked and says when it ends",
  () =>
    Effect.gen(function* () {
      yield* show({ addToFolder: { id: "folder", name: "Reading" } });
      yield* act(() => tile("a").click());
      yield* act(() => tile("a").click());
      yield* act(() => tile("c").click());
      expect(picked()).toEqual(["c"]);
      yield* press("c", "e");
      expect(writes).toEqual([]);
      yield* press("c", "Escape");
      expect(emitted.mock.calls.map(([event]) => event)).toEqual([
        { _tag: "LeftFolder", added: false },
      ] as never);
    })
);

it.live("deleting picked cards from Trash asks first", () =>
  Effect.gen(function* () {
    yield* show({
      cards: [card("a", { isDeleted: true }), card("b", { isDeleted: true })],
      view: "trash",
    });
    yield* press("a", "x");
    yield* press("a", "Delete");
    const dialog = document.querySelector("[role=alertdialog]")!;
    expect(writes).toEqual([]);
    yield* act(() => [...dialog.querySelectorAll("button")].at(-1)?.click());
    yield* settle();
    expect(writes).toHaveLength(1);
    expect(picked()).toEqual([]);
  })
);
