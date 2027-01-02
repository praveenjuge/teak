import { afterEach, expect } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { makeAppStore } from "../appQueryClient";
import { cardWrite } from "../cardRefresh";
import type { ClientCard } from "../cardTypes";
import { setLocalLibrary } from "../localLibrary/reader";
import { cardQueries } from "../queries/cards";

const card = (id: string, isArchived: boolean) =>
  ({
    aiTags: [],
    createdAt: 1,
    id,
    isArchived,
    tags: [],
    title: id,
    type: "text",
    updatedAt: 1,
  }) as unknown as ClientCard;

let close = () => {};
afterEach(() => close());

it.live("a list read during an edit is read again after the edit", () =>
  Effect.gen(function* () {
    let archived: ClientCard[] = [];
    close = setLocalLibrary({
      answers: () => true,
      caughtUp: Effect.void,
      changed: () => {},
      matches: () => undefined,
      page: () =>
        Effect.sync(() => ({
          items: archived,
          pageInfo: { hasMore: false, nextCursor: null },
        })),
    });
    const store = yield* makeAppStore({ retry: false });
    const archive = cardQueries.search({ showArchivedOnly: true });
    const entry = store.entry(archive.queryKey, archive as never);
    store.observe(entry);
    yield* store.fetch(entry);
    const shown = () =>
      store
        .getQueryData<{ pages: { items: ClientCard[] }[] }>(archive.queryKey)
        ?.pages.flatMap(({ items }) => items.map(({ id }) => id));
    expect(shown()).toEqual([]);

    // Another card is being pinned as the archived one arrives.
    const meta = {
      invalidates: cardWrite((_: { cardId: string }, answer?: ClientCard) => ({
        answer,
        cardIds: ["pinned"],
      })),
    };
    const variables = { cardId: "pinned" };
    store.writeStarted(meta, variables);
    archived = [card("archived", true)];
    yield* store.invalidateQueries({ queryKey: archive.queryKey });
    expect(shown()).toEqual([]);

    yield* store.writeSettled(meta, {
      result: card("pinned", false),
      variables,
    });
    yield* Effect.sleep(200);
    expect(shown()).toEqual(["archived"]);
  })
);
