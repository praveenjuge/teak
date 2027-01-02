import { afterEach, expect, it } from "@teak/shared/testing/effectTest";
import { Effect, Fiber } from "effect";
import { fetchKey } from "../appQueries";
import type { ClientCard } from "../cardTypes";
import { setLocalLibrary } from "../localLibrary/reader";

let close = () => {};
afterEach(() => close());

const LIBRARY = ["app", "listLibraryCards", { query: {} }, "pages", 30];
const readPage = () => fetchKey(LIBRARY, { cursor: null, numItems: 30 });

// In a file of its own: another test would have loaded the Markdown tools.
it.live("a page from the browser's copy has a change made while it waits", () =>
  Effect.gen(function* () {
    let items = [{ content: "Old", id: "old", type: "text" }];
    close = setLocalLibrary({
      answers: () => true,
      caughtUp: Effect.void,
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
