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
const { act, openPage, renderHtml, draw } =
  await import("@/__tests__/helpers/page");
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
