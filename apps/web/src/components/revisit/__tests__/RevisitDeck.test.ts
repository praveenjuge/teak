import { afterAll, afterEach, beforeEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { Effect } from "effect";
import type { Page } from "@/__tests__/helpers/page";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}

const { act, openPage, draw } = await import("@/__tests__/helpers/page");
const { configureAnalytics, resetAnalytics } = await import(
  "@teak/shared/analytics"
);
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const Component = await import("effect/ui/Component");
const { ChangeArchived, RevisitDeck } = await import("../RevisitDeck");

const Deck = RevisitDeck.pipe(
  Component.provide(
    ChangeArchived.toLayer(({ archived, cardId, round }) =>
      Effect.map(
        Effect.promise(() => (archived ? archive(cardId) : unarchive(cardId))),
        (ok) => ({ _tag: "Changed" as const, archived, cardId, ok, round })
      )
    )
  )
);

const card = (id: string) => ({
  id,
  content: `Card ${id}`,
  createdAt: 1,
  tags: [],
  type: "text",
});
const ids = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, index) => `${prefix}${index}`);
/** The view's cards, answered in one page, for one shuffle seed. */
const deal = (cardIds: string[], seed = 0) =>
  transport.reply(
    "listLibraryCards",
    {
      items: cardIds.map(card),
      pageInfo: { hasMore: false, nextCursor: null },
    },
    (args) =>
      (args.query as { shuffleSeed?: number } | undefined)?.shuffleSeed === seed
  );

let root: Page;
let events: [string, unknown][];
let archive: ReturnType<typeof mock<(id: string) => Promise<boolean>>>;
let unarchive: ReturnType<typeof mock<(id: string) => Promise<boolean>>>;
let opened: string[];
let left: string[];

beforeEach(() => {
  events = [];
  opened = [];
  left = [];
  archive = mock(() => Promise.resolve(true));
  unarchive = mock(() => Promise.resolve(true));
  configureAnalytics({
    capture: (event, properties) => events.push([event, properties]),
  });
  root = openPage(
    document.body.appendChild(document.createElement("div")),
    transport.client
  );
});
afterEach(async () => {
  await act(() => root.close());
  resetAnalytics();
  transport.reset();
  document.body.replaceChildren();
});
afterAll(() => GlobalRegistrator.unregister());

const show = async (seed = 0, shown = Deck) => {
  await act(async () => {
    root.show(
      draw(
        shown,
        {
          query: JSON.stringify({
            shuffleSeed: seed,
            sort: "shuffle",
            tag: "rv",
          }),
        },
        (event) => {
          if (event._tag === "OpenCard") {
            opened.push(event.cardId);
          } else {
            left.push(event._tag === "Exit" ? "exit" : "startOver");
          }
        }
      )
    );
    await transport.settle();
  });
};

const deck = () => {
  const found = document.querySelector<HTMLElement>("[data-revisit-deck]");
  if (!found) {
    throw new Error("No deck");
  }
  return found;
};
const step = (action: () => void) =>
  act(async () => {
    action();
    await transport.settle();
  });
const press = (key: string) =>
  step(() =>
    deck().dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key })
    )
  );
const buttonNamed = (name: string) => {
  const found = [...deck().querySelectorAll("button")].find((item) =>
    (item.getAttribute("aria-label") ?? item.textContent)?.includes(name)
  );
  if (!found) {
    throw new Error(`No button "${name}"`);
  }
  return found;
};
const onTop = () =>
  deck().querySelector('button[aria-label^="Open details"]')?.textContent;
const status = () => deck().querySelector('[role="status"]')?.textContent;
const gate = () => {
  let open: (ok: boolean) => void = () => undefined;
  const answer = new Promise<boolean>((resolve) => {
    open = resolve;
  });
  return { answer, open };
};

test("keeping and archiving every card ends the round", async () => {
  await deal(ids("c", 3));
  await show();
  expect(status()).toStartWith("1 of 3.");
  expect(events).toEqual([["revisit_started", {}]]);
  await press("ArrowLeft");
  expect(archive).toHaveBeenCalledWith("c0");
  expect(onTop()).toBe("Card c1");
  await press("k");
  await step(() => buttonNamed("Keep").click());
  expect(status()).toBe("All caught up");
  expect(deck().textContent).toContain("1 archived · 2 kept");
  expect(events.at(-1)).toEqual([
    "revisit_finished",
    { archived: 1, completed: true, kept: 2 },
  ]);
  await step(() => buttonNamed("Start over").click());
  expect(left).toEqual(["startOver"]);
});

test("the keys still work after Archive is clicked", async () => {
  const { answer, open } = gate();
  archive.mockImplementation(() => answer);
  await deal(ids("c", 3));
  await show();
  const button = buttonNamed("Archive");
  button.focus();
  await step(() => button.click());
  expect(button.disabled).toBe(false);
  expect(button.getAttribute("aria-disabled")).toBe("true");
  await step(() => button.click());
  expect(archive).toHaveBeenCalledTimes(1);
  await step(() => open(true));
  expect(deck().contains(document.activeElement)).toBe(true);
});

test("Undo from the end brings the last archived card back", async () => {
  await deal(ids("c", 2));
  await show();
  await press("a");
  await press("k");
  expect(status()).toBe("All caught up");
  await press("z");
  expect(unarchive).toHaveBeenCalledWith("c0");
  expect(onTop()).toBe("Card c0");
  await press("z");
  expect(unarchive).toHaveBeenCalledTimes(1);
});

test("a failed archive leaves the card on top", async () => {
  archive.mockImplementation(() => Promise.resolve(false));
  await deal(ids("c", 3));
  await show();
  await press("a");
  expect(onTop()).toBe("Card c0");
  await press("z");
  expect(unarchive).not.toHaveBeenCalled();
});

test("Z pressed while an archive is on its way takes that archive back", async () => {
  const { answer, open } = gate();
  archive.mockImplementation(() => answer);
  await deal(ids("c", 3));
  await show();
  await press("a");
  await press("z");
  await press("k");
  expect(onTop()).toBe("Card c0");
  expect(unarchive).not.toHaveBeenCalled();
  await step(() => open(true));
  expect(unarchive).toHaveBeenCalledWith("c0");
  expect(onTop()).toBe("Card c0");
  await press("k");
  expect(onTop()).toBe("Card c1");
});

test("an archive that lands after the view changed leaves the new deal alone", async () => {
  const { answer, open } = gate();
  archive.mockImplementation(() => answer);
  await deal(ids("c", 4));
  await deal(ids("d", 4), 1);
  await show();
  await press("a");
  await show(1);
  expect(onTop()).toBe("Card d0");
  await step(() => open(true));
  expect(status()).toStartWith("1 of 4.");
  await press("z");
  expect(unarchive).not.toHaveBeenCalled();
});

test("a second round repeats no card", async () => {
  await deal(ids("c", 22));
  await show();
  for (let kept = 0; kept < 20; kept += 1) {
    await press("k");
  }
  await step(() => buttonNamed("Revisit 20 more").click());
  expect(status()).toStartWith("1 of 2.");
  expect(onTop()).toBe("Card c20");
});

test("Space opens the card's details, and Close leaves the deck", async () => {
  await deal(ids("c", 2));
  await show();
  await press(" ");
  expect(opened).toEqual(["c0"]);
  await step(() => buttonNamed("Close Revisit").click());
  expect(left).toEqual(["exit"]);
  await act(() => root.show());
  expect(events.at(-1)).toEqual([
    "revisit_finished",
    { archived: 0, completed: false, kept: 0 },
  ]);
});

const pointer = (target: Element, type: string, clientX: number) =>
  step(() =>
    target.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        button: 0,
        clientX,
        pointerId: 1,
      })
    )
  );

test("a long swipe keeps the card, and a short one doesn't open it", async () => {
  await deal(ids("c", 2));
  await show();
  const details = buttonNamed("Open details");
  await pointer(details, "pointerdown", 100);
  await pointer(details, "pointermove", 140);
  await pointer(details, "pointerup", 140);
  await step(() => details.click());
  expect(opened).toEqual([]);
  expect(onTop()).toBe("Card c0");

  await pointer(details, "pointerdown", 100);
  await pointer(details, "pointermove", 220);
  expect(deck().textContent).toContain("Release to keep");
  await pointer(details, "pointerup", 220);
  expect(onTop()).toBe("Card c1");
  expect(deck().textContent).not.toContain("Release to keep");
});

test("cards that couldn't load can be tried again", async () => {
  transport.seed("listLibraryCards", new Error("Fixture outage"));
  await show();
  expect(status()).toBe("Couldn't load cards");
  transport.seed("listLibraryCards", {
    items: ids("c", 1).map(card),
    pageInfo: { hasMore: false, nextCursor: null },
  });
  await step(() => buttonNamed("Retry").click());
  expect(onTop()).toBe("Card c0");
});

test.each([
  [true, 1],
  [false, 0],
])(
  "archives through the app's own action (it works: %s)",
  async (works, top) => {
    transport.onCall(() =>
      works
        ? Promise.resolve({
            failedIds: [],
            results: [{ cardId: "c0", status: "success" }],
          })
        : Promise.reject(new Error("Backend unavailable"))
    );
    await deal(ids("c", 3));
    await show(0, RevisitDeck.pipe(Component.provide(ChangeArchived.layer)));
    await press("a");
    expect(transport.calls.map(({ path }) => path)).toEqual(["bulkCards"]);
    expect(onTop()).toBe(`Card c${top}`);
  }
);
