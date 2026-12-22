import { afterEach, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { Effect } from "effect";
import type { Root } from "react-dom/client";
import type { Empty } from "../emptyState";
import type { LibraryBodyEvent } from "../LibraryBody";

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const { act } = await import("react");
const { hydrateRoot } = await import("react-dom/client");
const { renderToString } = await import("react-dom/server");
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const { TestRouter } = await import("@/__tests__/helpers/router");
const { markdownTools } = await import("@/lib/markdownLater");
// A save waits for these; loaded here so a slow import can't outlast settle().
await Effect.runPromise(markdownTools);
const transport = await createAppTransport();
const { EffectView } = await import("@/components/ui/EffectView");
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

let root: Root | undefined;
let container: HTMLElement;
const emitted = mock((_event: LibraryBodyEvent) => undefined);
const view = (props: Partial<typeof plain>) => (
  <TestRouter>
    <transport.Provider>
      <EffectView
        component={LibraryBody}
        onEmit={emitted}
        props={{ ...plain, ...props }}
      />
    </transport.Provider>
  </TestRouter>
);
const hydrate = async (props: Partial<typeof plain>) => {
  container = document.body.appendChild(document.createElement("div"));
  container.innerHTML = renderToString(view(props));
  await act(() => {
    root = hydrateRoot(container, view(props));
  });
};
const show = (props: Partial<typeof plain>) =>
  act(() => root?.render(view(props)));
afterEach(async () => {
  await act(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
  transport.reset();
  emitted.mockClear();
});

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

test("an empty folder offers cards, and a deleted one the way out", async () => {
  await hydrate({
    empty: { _tag: "Folder", folderId: "folder_1", hidden: true },
  });
  expect(container.textContent).toContain("Some cards are hidden");
  await act(() => button("Add cards").click());
  await show({ empty: { _tag: "MissingFolder" } });
  expect(container.textContent).not.toContain("Some cards are hidden");
  await act(() => button("Go to Everything").click());
  expect(events()).toEqual([
    { _tag: "AddedCards", folderId: "folder_1" },
    { _tag: "WentToEverything" },
  ]);
});

test("a search by meaning can be retried until the rate limit", async () => {
  await hydrate({
    empty: { _tag: "Similar", like: true, outcome: "unavailable" },
  });
  await act(() => button("Try again").click());
  expect(events()).toEqual([{ _tag: "Retried" }]);
  await show({
    empty: { _tag: "Similar", like: true, outcome: "rate_limited" },
  });
  expect(container.textContent).toContain("Too many searches");
  expect(container.querySelector("button")).toBeNull();
});

test("no results keeps the suggestion literal and removes the chosen filter", async () => {
  const suggestion = "<img src=x>{suggestion}";
  await hydrate({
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
  await act(() => button(suggestion).click());
  await act(() => button("#design").click());
  await act(() => button("Clear filters").click());
  expect(events()).toEqual([
    { _tag: "UsedSuggestion", search: suggestion },
    { _tag: "RemovedChip", key: "tag" },
    { _tag: "ClearedSearch" },
  ]);
});

test("a search of only words clears as a search, once they are chips too", async () => {
  await hydrate({
    empty: noResults({ chips: [{ key: "keyword-zzz", label: "zzz" }] }),
  });
  expect(button("Clear search")).toBeDefined();
  expect(container.textContent).not.toContain("Save as a note");
  await show({ empty: noResults({ hasFilters: true, query: "" }) });
  expect(button("Clear filters")).toBeDefined();
});

test("a search is saved as a note once, however often it is pressed", async () => {
  const saves: unknown[] = [];
  let finish: (() => void) | undefined;
  transport.onCall(({ args }) => {
    saves.push(args);
    return new Promise((resolve) => {
      finish = () => resolve({ cardId: "card-1", status: "created" });
    });
  });
  await hydrate({ empty: noResults({ noteText: "call the dentist" }) });
  await act(async () => {
    button("Save as a note").click();
    button("Save as a note").click();
    await transport.settle();
  });
  expect(saves).toHaveLength(1);
  expect(saves[0]).toMatchObject({ body: { content: "call the dentist" } });
  expect(button("Save as a note").disabled).toBe(true);
  await act(async () => {
    finish?.();
    await transport.settle();
  });
  expect(button("Save as a note").disabled).toBe(false);
});

test("the composer keeps its place and its element as cards come and go", async () => {
  const grid = (...ids: string[]) => ({
    grid: { ...plain.grid, cards: ids.map(card) as never[] },
    showsComposer: true,
  });
  await hydrate(grid("a"));
  const composer = container.querySelector("[data-new-note-composer]");
  expect(composer).not.toBeNull();
  await show({ ...grid("b", "a"), related: true });
  expect(container.querySelector("[data-new-note-composer]")).toBe(composer);
  await act(() => button("Hide related").click());
  expect(button("Hide related").getAttribute("aria-pressed")).toBe("false");
  await act(() =>
    container.querySelector<HTMLElement>("[data-card-id=b]")?.click()
  );
  expect(events()).toMatchObject([
    { _tag: "ToggledRelated" },
    { _tag: "Opened", card: { id: "b" }, fromGrid: true },
  ]);
});

test("J goes to the grid when nothing has the focus", async () => {
  await hydrate({
    grid: { ...plain.grid, cards: [card("a"), card("b")] as never[] },
  });
  (document.activeElement as HTMLElement | null)?.blur();
  await act(() =>
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        key: "j",
      })
    )
  );
  expect((document.activeElement as HTMLElement).dataset.cardId).toBe("a");
});
