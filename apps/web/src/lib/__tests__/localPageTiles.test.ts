import { afterEach, expect, it } from "@teak/shared/testing/effectTest";
import { Effect, Fiber } from "effect";
import { fetchKey } from "../appQueries";
import type { ClientCard } from "../cardTypes";
import { setLocalLibrary } from "../localLibrary/reader";

let close = () => {};
afterEach(() => close());

const LIBRARY = ["app", "listLibraryCards", { query: {} }, "pages", 30];
const readPage = () => fetchKey(LIBRARY, { cursor: null, numItems: 30 });

// First: later tests have the Markdown tools loaded already.
it.live("a page from the browser's copy has a change made while it waits", () =>
  Effect.gen(function* () {
    let items = [{ content: "Old", id: "old", type: "text" }];
    close = setLocalLibrary({
      answers: () => true,
      changed: () => {},
      matches: () => undefined,
      page: () => Effect.sync(() => ({ items, pageInfo: { hasMore: false } })),
    });
    const reading = yield* Effect.forkChild(readPage(), {
      startImmediately: true,
    });
    items = [{ content: "New", id: "new", type: "text" }];
    const page = (yield* Fiber.join(reading)) as { items: ClientCard[] };
    expect(page.items.map(({ id }) => id as string)).toEqual(["new"]);
  })
);

it.live("cards from the browser's copy come with their tiles' words", () =>
  Effect.gen(function* () {
    const items = [
      { content: "Shopping\n\n- [ ] **Milk**", id: "note", type: "text" },
    ] as unknown as ClientCard[];
    close = setLocalLibrary({
      answers: () => true,
      changed: () => {},
      matches: () => undefined,
      page: () => Effect.succeed({ items, pageInfo: { hasMore: false } }),
    });
    const page = (yield* readPage()) as { items: ClientCard[] };
    // Without them the tile shows a rough reading first: "Milk", no task.
    expect(page.items[0]?.tileText).toMatchObject({
      heading: "Shopping",
      rows: [{ checked: false, text: "Milk" }],
    });
  })
);
