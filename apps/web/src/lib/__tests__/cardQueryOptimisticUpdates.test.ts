import { describe, expect, it } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import type { Doc, Id } from "@teak/shared/model";
import { cardQueries } from "@/lib/queries/cards";
import {
  addCaptureToSearchQueries,
  addCardToSearchQueries,
  applyCardFieldUpdate,
  cardAfterFieldUpdate,
  cardMatchesSearchQuery,
  updateCardInSearchQueries,
} from "../cardQueryOptimisticUpdates";

const card = (overrides: Partial<Doc<"cards">> = {}): Doc<"cards"> =>
  ({
    _creationTime: 1,
    _id: "card-1" as Id<"cards">,
    content: "favorite design note",
    createdAt: 1,
    isFavorited: true,
    type: "text",
    updatedAt: 1,
    userId: "user-1",
    ...overrides,
  }) as Doc<"cards">;

type GridArgs = Parameters<typeof cardQueries.search>[0] & object;

/** A cache holding card grids as the library reads them, a page at a time. */
const cacheWith = (
  grids: { args: GridArgs; pages: Doc<"cards">[][] }[],
  { cards = [] as Doc<"cards">[], urlCards = [] as unknown[] } = {}
) => {
  const client = new QueryClient();
  for (const { args, pages } of grids) {
    client.setQueryData(cardQueries.search(args).queryKey, {
      pageParams: pages.map((_page, index) => ({
        cursor: index === 0 ? null : `page-${index}`,
        numItems: 20,
      })),
      pages: pages.map((page, index) => ({
        continueCursor: index + 1 < pages.length ? `page-${index + 1}` : null,
        isDone: index + 1 === pages.length,
        page: page as never,
      })),
    });
  }
  for (const single of cards) {
    client.setQueryData(cardQueries.card({ id: single._id }).queryKey, single);
  }
  for (const [index, value] of urlCards.entries()) {
    client.setQueryData(
      cardQueries.byUrlId({ id: `url-${index}` }).queryKey,
      value as never
    );
  }
  const grid = (args: GridArgs, page = 0) =>
    client.getQueryData(cardQueries.search(args).queryKey)?.pages[page]?.page as
      | Doc<"cards">[]
      | undefined;
  return { client, grid };
};

describe("card query optimistic updates", () => {
  it("matches the same favorite and search filters as the rendered list", () => {
    expect(cardMatchesSearchQuery(card(), { favoritesOnly: true })).toBe(true);
    expect(
      cardMatchesSearchQuery(card({ isFavorited: false }), {
        favoritesOnly: true,
      })
    ).toBe(false);
    expect(cardMatchesSearchQuery(card(), { searchQuery: "design note" })).toBe(
      true
    );
    expect(cardMatchesSearchQuery(card(), { searchQuery: "missing" })).toBe(
      false
    );
  });

  it("reads a smart folder by its search, not by the card's folders", () => {
    const toRead = card({
      content: "https://example.com/book",
      metadata: {
        linkCategory: {
          category: "book",
          fetchedAt: 1,
          sourceUrl: "https://example.com/book",
        },
      },
      type: "link",
      url: "https://example.com/book",
    });
    const smartFolder = {
      folderId: "folder-1" as Id<"folders">,
      folderQuery: "is:todo",
    };
    expect(cardMatchesSearchQuery(toRead, smartFolder)).toBe(true);
    expect(
      cardMatchesSearchQuery({ ...toRead, completedAt: 5 }, smartFolder)
    ).toBe(false);
    expect(
      cardMatchesSearchQuery(toRead, { ...smartFolder, searchQuery: "is:done" })
    ).toBe(false);
    expect(
      cardMatchesSearchQuery(toRead, { folderId: "folder-1" as Id<"folders"> })
    ).toBe(false);
  });

  it("drops a hidden card unless the query names its reserved tag", () => {
    const hidden = card({ tags: ["secret"], isHidden: true });
    expect(cardMatchesSearchQuery(hidden, {})).toBe(false);
    expect(cardMatchesSearchQuery(hidden, { searchQuery: "secret" })).toBe(
      false
    );
    expect(cardMatchesSearchQuery(hidden, { searchQuery: "#secret" })).toBe(
      true
    );
    expect(cardMatchesSearchQuery(hidden, { tag: "Secret" })).toBe(true);
  });

  it("keeps a card the server matched on text the client lacks when another card changes", () => {
    const pdf = card({
      _id: "card-2" as Id<"cards">,
      content: "scan.pdf",
      hasExtractedText: true,
      type: "document",
    });
    const related = {
      ...card({ _id: "card-3" as Id<"cards">, content: "billing" }),
      matchedByMeaning: true,
    };
    const args = { searchQuery: "invoice" };
    const { client, grid } = cacheWith([
      { args, pages: [[card({ content: "invoice" }), pdf, related]] },
    ]);

    updateCardInSearchQueries(client, "card-1" as Id<"cards">, (current) => ({
      ...current,
      isFavorited: false,
    }));

    expect(grid(args)?.map((entry) => entry._id)).toEqual([
      "card-1",
      "card-2",
      "card-3",
    ]);
  });

  it("puts a new card on the first newest-first page of the grids it belongs in", () => {
    const grids: GridArgs[] = [
      {},
      { sort: "oldest" },
      { searchQuery: "design" },
      { favoritesOnly: true },
      { types: ["text"] },
    ];
    const { client, grid } = cacheWith(
      grids.map((args) => ({ args, pages: [[card()], [card()]] }))
    );

    addCardToSearchQueries(
      client,
      card({ _id: "new-card" as Id<"cards">, isFavorited: undefined })
    );

    const gotNewCard = (args: GridArgs, page: number) =>
      grid(args, page)?.[0]?._id === "new-card";
    expect(grids.map((args) => gotNewCard(args, 0))).toEqual([
      true,
      false,
      false,
      false,
      true,
    ]);
    expect(grids.some((args) => gotNewCard(args, 1))).toBe(false);
  });

  it("removes an unfavorited card from paginated Favorites pages", () => {
    const args = { favoritesOnly: true };
    const { client, grid } = cacheWith([{ args, pages: [[card()]] }]);

    const updatedCard = updateCardInSearchQueries(
      client,
      "card-1" as Id<"cards">,
      (current) => ({ ...current, isFavorited: false })
    );

    expect(updatedCard?.isFavorited).toBe(false);
    expect(grid(args)).toEqual([]);
  });

  it("updates the open card's own query, so its dialog shows the edit at once", () => {
    const detail = (id: string) => ({
      ...card({ _id: id as Id<"cards"> }),
      fileUrl: "https://f",
    });
    const { client } = cacheWith([], {
      urlCards: [detail("card-1"), detail("card-2"), null],
    });

    updateCardInSearchQueries(client, "card-1" as Id<"cards">, (current) => ({
      ...current,
      tags: ["kept"],
    }));

    const byUrl = (index: number) =>
      client.getQueryData(cardQueries.byUrlId({ id: `url-${index}` }).queryKey);
    expect(byUrl(0)).toEqual({ ...detail("card-1"), tags: ["kept"] });
    expect(byUrl(1)).toEqual(detail("card-2"));
    expect(byUrl(2)).toBeNull();
  });

  it("leaves the open card's query alone when an update removes the card", () => {
    const { client } = cacheWith([], { urlCards: [card()] });

    updateCardInSearchQueries(client, "card-1" as Id<"cards">, () => null);

    expect(
      client.getQueryData(cardQueries.byUrlId({ id: "url-0" }).queryKey)
    ).toEqual(card());
  });
});

/** A cache holding one grid page and the card's own query. */
const storeWith = (cards: Doc<"cards">[]) => {
  const { client, grid } = cacheWith([{ args: {}, pages: [cards] }], {
    cards: cards.slice(0, 1),
  });
  return {
    client,
    grid: () => grid({}),
    single: () =>
      cards[0] &&
      client.getQueryData(cardQueries.card({ id: cards[0]._id }).queryKey),
  };
};

describe("an edit to one card's field", () => {
  const cardId = "card-1" as Id<"cards">;

  it("hides a card at once when it gets a hidden tag", () => {
    const store = storeWith([card()]);
    applyCardFieldUpdate(
      store.client,
      { cardId, field: "tags", value: [" Secret ", "secret"] },
      5
    );
    expect(store.grid()).toEqual([]);
    expect(store.single()).toMatchObject({
      isHidden: true,
      tags: ["Secret"],
      updatedAt: 5,
    });
  });

  it("takes a deleted card out of the grid and marks its own query deleted", () => {
    const store = storeWith([card()]);
    applyCardFieldUpdate(store.client, { cardId, field: "delete" }, 5);
    expect(store.grid()).toEqual([]);
    expect(store.single()).toMatchObject({ deletedAt: 5, isDeleted: true });
  });

  it("marks a link done, and an edited title as the person's own", () => {
    const link = card({ type: "link", url: "https://example.com" });
    const store = storeWith([link]);
    applyCardFieldUpdate(store.client, { cardId, field: "done" }, 5);
    expect(store.single()?.completedAt).toBe(5);
    applyCardFieldUpdate(
      store.client,
      { cardId, field: "metadataTitle", value: "  Mine  " },
      6
    );
    expect(store.single()).toMatchObject({
      metadataTitle: "Mine",
      metadataTitleEdited: true,
    });
  });

  it("sets a favorite to the value asked for, as the server does", () => {
    const favorited = card({ isFavorited: true });
    expect(
      cardAfterFieldUpdate(
        favorited,
        { cardId, field: "isFavorited", value: true },
        5
      )?.isFavorited
    ).toBe(true);
    expect(
      cardAfterFieldUpdate(
        favorited,
        { cardId, field: "isFavorited", value: false },
        5
      )?.isFavorited
    ).toBe(false);
    expect(
      cardAfterFieldUpdate(favorited, { cardId, field: "isFavorited" }, 5)
        ?.isFavorited
    ).toBe(false);
  });

  it("adds a palette color the way the server saves it", () => {
    const palette = card({ colors: [{ hex: "#000000" }], type: "palette" });
    const store = storeWith([palette]);
    applyCardFieldUpdate(
      store.client,
      { cardId, field: "addColor", value: "#FF0000" },
      5
    );
    expect(store.single()?.colors).toEqual([
      { hex: "#000000" },
      { hex: "#FF0000" },
    ]);
  });

  it("predicts nothing for an AI tag removal that names no tag", () => {
    expect(
      cardAfterFieldUpdate(card(), { cardId, field: "removeAiTag" }, 5)
    ).toBeNull();
  });
});

describe("a capture being saved from the composer", () => {
  const firstPage = (page: Doc<"cards">[]) => {
    const { client, grid } = cacheWith([{ args: {}, pages: [page] }]);
    return {
      get page() {
        return grid({}) ?? [];
      },
      store: client,
    };
  };
  const link = card({
    _id: "saved-link" as Id<"cards">,
    content: "https://www.example.com/post/",
    isArchived: true,
    isFavorited: undefined,
    type: "link",
    url: "https://www.example.com/post/",
  });
  const note = card({ _id: "note" as Id<"cards">, isFavorited: undefined });

  it("moves a link already in the list to the top instead of adding a second tile", () => {
    const grid = firstPage([note, link]);

    addCaptureToSearchQueries(grid.store, {
      content: "http://example.com/post?utm_source=x",
      id: "optimistic" as Id<"cards">,
      now: 50,
    });

    expect(grid.page.map((entry) => entry._id)).toEqual(["saved-link", "note"]);
    expect(grid.page[0]).toMatchObject({ savedAt: 50, isArchived: undefined });
  });

  it("adds a placeholder tile for a new link or a note", () => {
    for (const content of ["https://example.com/new", "A note about it"]) {
      const grid = firstPage([note, link]);
      addCaptureToSearchQueries(grid.store, {
        content,
        id: "optimistic" as Id<"cards">,
        now: 50,
      });
      expect(grid.page.map((entry) => entry._id)).toEqual([
        "optimistic",
        "note",
        "saved-link",
      ]);
    }
  });

  it("never moves a card in Trash", () => {
    const grid = firstPage([note, { ...link, isDeleted: true }]);
    addCaptureToSearchQueries(grid.store, {
      content: "https://www.example.com/post/",
      id: "optimistic" as Id<"cards">,
      now: 50,
    });
    expect(grid.page[0]._id).toBe("optimistic" as Id<"cards">);
  });
});
