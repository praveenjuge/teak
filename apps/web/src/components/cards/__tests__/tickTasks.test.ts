import { afterEach, expect } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Deferred, Effect } from "effect";
import type { Page } from "@/__tests__/helpers/page";
import type { ClientCard } from "@/lib/cardTypes";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}

const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const { act, openPage } = await import("@/__tests__/helpers/page");
const { cardQueries } = await import("@/lib/queries/cards");
const { cachedPins } = await import("@/lib/cardMutations");
const { cachedCard } = await import("@/lib/cardQueryOptimisticUpdates");
const { Card } = await import("./CardView");

const note = {
  aiTags: [],
  content: "Groceries\n\n- [ ] **Oat** milk\n- [ ] Eggs",
  createdAt: 1,
  id: "note_1",
  isPinned: true,
  tags: [],
  type: "text",
  updatedAt: 1,
} as unknown as ClientCard;

let root: Page | undefined;
afterEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* act(() => root?.close());
      root = undefined;
      document.body.innerHTML = "";
      transport.reset();
    })
  )
);

/** The note is on a page the app has read. */
const listed = () =>
  transport.client.setQueryData(cardQueries.search({}).queryKey, {
    pageParams: [{ cursor: null, numItems: 20 }],
    pages: [{ items: [note], pageInfo: { hasMore: false, nextCursor: null } }],
  } as never);

const show = Effect.fnUntraced(function* (props = {}) {
  const container = document.createElement("div");
  document.body.append(container);
  root = openPage(container, transport.client);
  const opened: string[] = [];
  yield* act(() =>
    root?.show(
      Card({ card: note, onClick: ({ id }) => opened.push(id), ...props })
    )
  );
  // The Markdown tools arrive once the page is idle.
  yield* act(() => Effect.sleep(300));
  const boxes = () => [
    ...container.querySelectorAll<HTMLElement>("[role=checkbox]"),
  ];
  const press = (index: number) =>
    act(() =>
      Effect.gen(function* () {
        boxes()[index]?.click();
        yield* transport.settle();
        yield* Effect.sleep(20);
      })
    );
  const card = () => container.querySelector<HTMLElement>("[data-slot=card]");
  const key = (name: string, init: KeyboardEventInit = {}) =>
    act(() =>
      Effect.gen(function* () {
        card()?.dispatchEvent(
          new KeyboardEvent("keydown", {
            bubbles: true,
            cancelable: true,
            key: name,
            ...init,
          })
        );
        yield* transport.settle();
        yield* Effect.sleep(20);
      })
    );
  return { boxes, card, key, opened, press };
});

it.live("a press on a task's box ticks it where the note shows", () =>
  Effect.gen(function* () {
    const { client } = transport;
    listed();
    client.setQueryData(cardQueries.pinned().queryKey, {
      items: [note],
    } as never);
    // The server hasn't answered yet.
    const answer = yield* Deferred.make<ClientCard>();
    transport.onCall(() => Deferred.await(answer));
    const { boxes, opened, press } = yield* show();
    expect(
      boxes().map((box) => [
        box.getAttribute("aria-label"),
        box.getAttribute("aria-checked"),
      ])
    ).toEqual([
      ["Oat milk", "false"],
      ["Eggs", "false"],
    ]);

    yield* press(0);

    expect(opened).toEqual([]);
    expect(transport.calls).toMatchObject([
      {
        args: {
          body: { tasks: [{ checked: true, line: 2, text: "**Oat** milk" }] },
          params: { cardId: "note_1" },
        },
        path: "updateCard",
      },
    ]);
    const ticked = {
      content: "Groceries\n\n- [ ] Eggs\n- [x] **Oat** milk",
      tileText: {
        rows: [
          { checked: false, text: "Eggs" },
          { checked: true, text: "Oat milk" },
        ],
      },
    };
    expect(cachedCard(client, "note_1")).toMatchObject(ticked);
    expect(cachedPins(client)).toMatchObject([ticked]);
    // Later changes wait for this one.
    yield* Deferred.succeed(answer, { ...note, content: ticked.content });
    yield* transport.settle();
  })
);

it.live("a focused card's number keys tick its tasks", () =>
  Effect.gen(function* () {
    listed();
    transport.onCall(() => Effect.never);
    const { card, key, opened } = yield* show();
    expect(card()?.getAttribute("aria-description")).toBe("1 Oat milk, 2 Eggs");
    expect(card()?.getAttribute("aria-keyshortcuts")).toEndWith(" 1 2");

    yield* key("3");
    yield* key("2", { ctrlKey: true });
    expect(transport.calls).toEqual([]);
    yield* key("2");

    expect(opened).toEqual([]);
    expect(transport.calls).toMatchObject([
      { args: { body: { tasks: [{ checked: true, line: 3, text: "Eggs" }] } } },
    ]);
  })
);

it.live(
  "while selecting, or in Trash, a press on a box is one on the card",
  () =>
    Effect.gen(function* () {
      const selecting = yield* show({ isSelectionMode: true });
      yield* selecting.press(0);
      yield* selecting.key("1");
      expect(selecting.opened).toEqual(["note_1"]);
      yield* act(() => root?.close());

      const trashed = yield* show({ card: { ...note, isDeleted: true } });
      yield* trashed.press(0);
      expect(trashed.opened).toEqual(["note_1"]);
      expect(transport.calls).toEqual([]);
    })
);
