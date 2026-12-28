import { afterEach, expect, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { Page } from "@/__tests__/helpers/page";
import type { Empty } from "../emptyState";
import type { LibraryBodyEvent } from "../LibraryBody";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
const { act, openPage, renderHtml, draw } = await import(
  "@/__tests__/helpers/page"
);
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const { markdownTools } = await import("@/lib/markdownLater");
// A save waits for these; loaded here so a slow import can't outlast settle().
await Effect.runPromise(markdownTools);
const transport = await createAppTransport();
const { LibraryBody } = await import("../LibraryBody");

const card = (id: string) =>
  ({
    id,
    content: id,
    createdAt: 1,
    type: "text",
    updatedAt: 1,
  }) as never;

const plain = {
  empty: { _tag: "Loading" } as Empty,
  grid: {
    addToFolder: null,
    cards: [] as never[],
    folder: null,
    hasMore: false,
    loadingMore: false,
    resetKey: "all",
    view: "library" as const,
  },
  pinned: [],
  related: null as boolean | null,
  settingUp: false,
  showsComposer: false,
  smartQuery: null,
  suggestion: null as string | null,
  trash: false,
};
const noResults = (change: Record<string, unknown> = {}): Empty => ({
  _tag: "NoResults",
  results: {
    canSearchEverything: false,
    chips: [],
    hasFilters: false,
    noteText: null,
    query: "zzz",
    suggestion: null,
    todo: false,
    ...change,
  },
});

let root: Page | undefined;
let container: HTMLElement;
const emitted = mock((_event: LibraryBodyEvent) => undefined);
const view = (props: Partial<typeof plain>) =>
  draw(LibraryBody, { ...plain, ...props }, emitted);
const hydrate = Effect.fnUntraced(function* (props: Partial<typeof plain>) {
  container = document.body.appendChild(document.createElement("div"));
  container.innerHTML = renderHtml(view(props), transport.client);
  yield* act(() => {
    root = openPage(container, transport.client, view(props));
  });
});
const show = (props: Partial<typeof plain>) =>
  act(() => root?.show(view(props)));
afterEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* act(() => root?.close());
      root = undefined;
      document.body.replaceChildren();
      transport.reset();
      emitted.mockClear();
    })
  )
);

const button = (label: string) => {
  const found = [...container.querySelectorAll("button")].find(
    ({ textContent }) => textContent === label
  );
  if (!found) {
    throw new Error(`Missing ${label}`);
  }
  return found;
};
const events = () =>
  emitted.mock.calls.map(([event]) =>
    event._tag === "Empty" ? event.event : event
  );

it.live("an empty folder offers cards, and a deleted one the way out", () =>
  Effect.gen(function* () {
    yield* hydrate({
      empty: { _tag: "Folder", folderId: "folder_1", hidden: true },
    });
    expect(container.textContent).toContain("Some cards are hidden");
    yield* act(() => button("Add cards").click());
    yield* show({ empty: { _tag: "MissingFolder" } });
    expect(container.textContent).not.toContain("Some cards are hidden");
    yield* act(() => button("Go to Everything").click());
    expect(events()).toEqual([
      { _tag: "AddedCards", folderId: "folder_1" },
      { _tag: "WentToEverything" },
    ]);
  })
);

it.live("a search by meaning can be retried until the rate limit", () =>
  Effect.gen(function* () {
    yield* hydrate({
      empty: { _tag: "Similar", like: true, outcome: "unavailable" },
    });
    yield* act(() => button("Try again").click());
    expect(events()).toEqual([{ _tag: "Retried" }]);
    yield* show({
      empty: { _tag: "Similar", like: true, outcome: "rate_limited" },
    });
    expect(container.textContent).toContain("Too many searches");
    expect(container.querySelector("button")).toBeNull();
  })
);

it.live(
  "no results keeps the suggestion literal and removes the chosen filter",
  () =>
    Effect.gen(function* () {
      const suggestion = "<img src=x>{suggestion}";
      yield* hydrate({
        empty: noResults({
          chips: [
            { key: "tag", label: "#design" },
            { key: "query", label: "zzz" },
          ],
          hasFilters: true,
          suggestion,
        }),
      });
      expect(container.querySelector("img")).toBeNull();
      expect(container.textContent).toContain(`Did you mean ${suggestion}?`);
      yield* act(() => button(suggestion).click());
      yield* act(() => button("#design").click());
      yield* act(() => button("Clear filters").click());
      expect(events()).toEqual([
        { _tag: "UsedSuggestion", search: suggestion },
        { _tag: "RemovedChip", key: "tag" },
        { _tag: "ClearedSearch" },
      ]);
    })
);

it.live("related cards keep the better spelling above them", () =>
  Effect.gen(function* () {
    yield* hydrate({
      grid: { ...plain.grid, cards: [card("related")] },
      related: true,
      suggestion: "sourdough",
    });
    const text = container.textContent ?? "";
    expect(text).toContain("Did you mean sourdough?");
    expect(text.indexOf("Did you mean")).toBeLessThan(
      text.indexOf("Hide related")
    );
    yield* act(() => button("sourdough").click());
    expect(events()).toEqual([{ _tag: "UsedSuggestion", search: "sourdough" }]);
  })
);

it.live(
  "a search of only words clears as a search, once they are chips too",
  () =>
    Effect.gen(function* () {
      yield* hydrate({
        empty: noResults({ chips: [{ key: "keyword-zzz", label: "zzz" }] }),
      });
      expect(button("Clear search")).toBeDefined();
      expect(container.textContent).not.toContain("Save as a note");
      yield* show({ empty: noResults({ hasFilters: true, query: "" }) });
      expect(button("Clear filters")).toBeDefined();
    })
);

it.live("a search is saved as a note once, however often it is pressed", () =>
  Effect.gen(function* () {
    const saves: unknown[] = [];
    let finish: (() => void) | undefined;
    transport.onCall(({ args }) => {
      saves.push(args);
      return new Promise((resolve) => {
        finish = () => resolve({ cardId: "card-1", status: "created" });
      });
    });
    yield* hydrate({ empty: noResults({ noteText: "call the dentist" }) });
    yield* act(() =>
      Effect.gen(function* () {
        button("Save as a note").click();
        button("Save as a note").click();
        yield* transport.settle();
      })
    );
    expect(saves).toHaveLength(1);
    expect(saves[0]).toMatchObject({ body: { content: "call the dentist" } });
    expect(button("Save as a note").disabled).toBe(true);
    yield* act(() =>
      Effect.gen(function* () {
        finish?.();
        yield* transport.settle();
      })
    );
    expect(button("Save as a note").disabled).toBe(false);
  })
);

it.live(
  "the composer keeps its place and its element as cards come and go",
  () =>
    Effect.gen(function* () {
      const grid = (...ids: string[]) => ({
        grid: { ...plain.grid, cards: ids.map(card) as never[] },
        showsComposer: true,
      });
      yield* hydrate(grid("a"));
      const composer = container.querySelector("[data-new-note-composer]");
      expect(composer).not.toBeNull();
      yield* show({ ...grid("b", "a"), related: true });
      expect(container.querySelector("[data-new-note-composer]")).toBe(
        composer
      );
      yield* act(() => button("Hide related").click());
      expect(button("Hide related").getAttribute("aria-pressed")).toBe("false");
      yield* act(() =>
        container.querySelector<HTMLElement>("[data-card-id=b]")?.click()
      );
      expect(events()).toMatchObject([
        { _tag: "ToggledRelated" },
        { _tag: "Opened", card: { id: "b" }, fromGrid: true },
      ]);
    })
);

it.live("J goes to the grid when nothing has the focus", () =>
  Effect.gen(function* () {
    yield* hydrate({
      grid: { ...plain.grid, cards: [card("a"), card("b")] as never[] },
    });
    (document.activeElement as HTMLElement | null)?.blur();
    yield* act(() =>
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          key: "j",
        })
      )
    );
    expect((document.activeElement as HTMLElement).dataset.cardId).toBe("a");
  })
);
