import { afterEach, expect, it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { fetchKey } from "../appQueries";
import type { ClientCard } from "../cardTypes";
import { setLocalLibrary } from "../localLibrary/reader";

let close = () => {};
afterEach(() => close());

const LIBRARY = ["app", "listLibraryCards", { query: {} }, "pages", 30];
const readPage = () => fetchKey(LIBRARY, { cursor: null, numItems: 30 });

it.live("cards from the browser's copy come with their tiles' words", () =>
  Effect.gen(function* () {
    const items = [
      { content: "Shopping\n\n- [ ] **Milk**", id: "note", type: "text" },
    ] as unknown as ClientCard[];
    close = setLocalLibrary({
      answers: () => true,
      caughtUp: Effect.void,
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
