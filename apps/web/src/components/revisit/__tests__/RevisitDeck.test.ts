import { afterAll, afterEach, beforeEach, expect, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { Page } from "@/__tests__/helpers/page";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}

const { act, openPage, draw } = await import("@/__tests__/helpers/page");
const { configureAnalytics, resetAnalytics } =
  await import("@teak/shared/telemetry/analytics");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const Component = await import("effect/ui/Component");
const { ChangeArchived, RevisitDeck, TellKept } =
  await import("../RevisitDeck");

const Deck = RevisitDeck.pipe(
  Component.provide(
    ChangeArchived.toLayer(({ archived, cardId, round }) =>
      Effect.map(
        Effect.promise(() => (archived ? archive(cardId) : unarchive(cardId))),
        (ok) => ({ _tag: "Changed" as const, archived, cardId, ok, round })
      )
    )
  ),
  Component.provide(TellKept.layer)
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
/** Each tag's cards, dealt 20 at a time as Teak deals them. */
const views = new Map<string, string[]>();
const deal = (cardIds: string[], tag = "rv") => views.set(tag, cardIds);
const dealt = (args: Record<string, unknown>) => {
  const { seen, tag } = args.body as { seen: string[]; tag: string };
  const cardIds = views.get(tag);
  if (!cardIds) {
    return Effect.fail(new Error("Fixture outage"));
  }
  const left = cardIds.filter((id) => !seen.includes(id));
  return { hasMore: left.length > 20, items: left.slice(0, 20).map(card) };
};
const bodiesOf = (path: string) =>
  transport.calls
    .filter((call) => call.path === path)
    .map(({ args }) => args.body);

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
  views.clear();
  transport.onCall(({ args, path }) =>
    path === "dealRevisitDeck" ? dealt(args) : null
  );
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
afterEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* act(() => root.close());
      resetAnalytics();
      transport.reset();
      document.body.replaceChildren();
    })
  )
);
afterAll(() => GlobalRegistrator.unregister());

const show = Effect.fnUntraced(function* (tag = "rv", shown = Deck) {
  yield* act(() =>
    Effect.gen(function* () {
      root.show(
        draw(
          shown,
          {
            query: {
              shuffleSeed: 7,
              sort: "shuffle",
              tag,
            },
          },
          (event) => {
            if (event._tag === "OpenCard") {
              opened.push(event.cardId);
            } else {
              left.push("exit");
            }
          }
        )
      );
      yield* transport.settle();
    })
  );
});

const deck = () => {
  const found = document.querySelector<HTMLElement>("[data-revisit-deck]");
  if (!found) {
    throw new Error("No deck");
  }
  return found;
};
const step = (action: () => void) =>
  act(() =>
    Effect.gen(function* () {
      action();
      yield* transport.settle();
    })
  );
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

it.live("keeping and archiving every card ends the round", () =>
  Effect.gen(function* () {
    deal(ids("c", 3));
    yield* show();
    expect(status()).toStartWith("1 of 3.");
    expect(events).toEqual([["revisit_started", {}]]);
    yield* press("ArrowLeft");
    expect(archive).toHaveBeenCalledWith("c0");
    expect(onTop()).toBe("Card c1");
    yield* press("k");
    yield* step(() => buttonNamed("Keep").click());
    expect(status()).toBe("All caught up");
    expect(deck().textContent).toContain("1 archived · 2 kept");
    expect(events.at(-1)).toEqual([
      "revisit_finished",
      { archived: 1, completed: true, kept: 2 },
    ]);
    yield* step(() => buttonNamed("Start over").click());
    expect(status()).toStartWith("1 of 3.");
    expect(bodiesOf("dealRevisitDeck")).toEqual([
      expect.objectContaining({ seen: [], startOver: false, tag: "rv" }),
      expect.objectContaining({ seen: [], startOver: true, tag: "rv" }),
    ]);
    expect(
      transport.calls.filter(({ path }) => path === "recordCardRevisited")
    ).toEqual(
      ["c1", "c2"].map((cardId) =>
        expect.objectContaining({
          args: { body: { kept: true }, params: { cardId } },
        })
      )
    );
  })
);

it.live(
  "an archive that lands after the view changed leaves the new deal alone",
  () =>
    Effect.gen(function* () {
      const { answer, open } = gate();
      archive.mockImplementation(() => answer);
      deal(ids("c", 4));
      deal(ids("d", 4), "other");
      yield* show();
      yield* press("a");
      yield* show("other");
      expect(onTop()).toBe("Card d0");
      yield* step(() => open(true));
      expect(status()).toStartWith("1 of 4.");
      yield* press("z");
      expect(unarchive).not.toHaveBeenCalled();
    })
);
