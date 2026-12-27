import { describe, expect, it } from "bun:test";

import {
  buildSearchableText,
  classifySearchToken,
  filterLocalCards,
  type LocalSearchCard,
  mergeCardsIntoLocalSearchCache,
  mergeLocalAndRemoteSearchResults,
  pruneCardsMissingFromRemote,
  resolveQuickSearchCommand,
  tokenizeSearchQuery,
} from "../../search";
import { CARD_SEARCH_TEXT_FIELDS } from "../../search/searchText";

type CardOverrides = Partial<LocalSearchCard> & { aiOcrText?: string };

const makeCard = (overrides: CardOverrides): LocalSearchCard => ({
  id: "card",
  aiTags: [],
  content: "",
  type: "text",
  createdAt: 0,
  isArchived: false,
  isFavorited: false,
  tags: [],
  updatedAt: 0,
  ...overrides,
});

describe("shared search helpers", () => {
  it("orders local results by saved date in the requested direction", () => {
    const cards = [
      makeCard({ id: "added-first", createdAt: 3000 }),
      makeCard({ id: "imported", createdAt: 1000 }),
      makeCard({ id: "twin-a", createdAt: 2000 }),
      makeCard({ id: "twin-b", createdAt: 2000 }),
    ];
    const ids = (sort?: "newest" | "oldest") =>
      filterLocalCards([...cards], { sort }).map((card): string => card.id);

    expect(ids()).toEqual(["added-first", "twin-b", "twin-a", "imported"]);
    expect(ids("oldest")).toEqual([
      "imported",
      "twin-a",
      "twin-b",
      "added-first",
    ]);
  });

  it("orders a card saved again by when it was saved again", () => {
    const cards = [
      makeCard({ id: "recent", createdAt: 5000 }),
      makeCard({
        id: "resaved",
        createdAt: 1000,
        savedAt: 9000,
      }),
      makeCard({ id: "legacy", createdAt: 3000 }),
    ];
    const ids = (sort: "newest" | "oldest") =>
      filterLocalCards([...cards], { sort }).map((card): string => card.id);
    expect(ids("newest")).toEqual(["resaved", "recent", "legacy"]);
    expect(ids("oldest")).toEqual(["legacy", "recent", "resaved"]);
    expect(
      mergeLocalAndRemoteSearchResults(cards, [], false, "newest").map(
        (card): string => card.id
      )
    ).toEqual(["resaved", "recent", "legacy"]);
  });

  it("finds a card first saved last year but saved again yesterday by a date word", () => {
    const day = 86_400_000;
    const now = Date.UTC(2026, 9, 24);
    const lastWeek = { start: now - 7 * day, end: now };
    const cards = [
      makeCard({
        id: "resaved",
        createdAt: now - 400 * day,
        savedAt: now - day,
      }),
      makeCard({ id: "old", createdAt: now - 400 * day }),
      makeCard({ id: "legacy-recent", createdAt: now - 2 * day }),
      makeCard({
        id: "created-recently-saved-later",
        createdAt: now - 3 * day,
        savedAt: now + day,
      }),
    ];
    expect(
      filterLocalCards(cards, { createdAtRange: lastWeek }).map(
        (card): string => card.id
      )
    ).toEqual(["resaved", "legacy-recent"]);
  });

  it("keeps the most recently saved cards when the cache is trimmed", () => {
    const cached = [
      makeCard({ id: "new", createdAt: 5000, updatedAt: 5000 }),
      makeCard({ id: "old", createdAt: 1000, updatedAt: 1000 }),
    ];
    const resaved = makeCard({
      id: "resaved",
      createdAt: 500,
      savedAt: 9000,
      updatedAt: 9000,
    });
    expect(
      mergeCardsIntoLocalSearchCache(cached, [resaved], 2)
        .map((card): string => card.id)
        .sort()
    ).toEqual(["new", "resaved"]);
  });

  it("merges local and remote hits in saved-date order", () => {
    const local = [
      makeCard({ id: "cached-old", createdAt: 1000 }),
      makeCard({ id: "both", createdAt: 2000 }),
    ];
    const remote = [
      makeCard({ id: "remote-new", createdAt: 3000 }),
      makeCard({ id: "both", createdAt: 2000 }),
    ];
    const ids = (sort: "newest" | "oldest") =>
      mergeLocalAndRemoteSearchResults(remote, local, true, sort).map(
        (card): string => card.id
      );
    expect(ids("newest")).toEqual(["remote-new", "both", "cached-old"]);
    expect(ids("oldest")).toEqual(["cached-old", "both", "remote-new"]);
  });

  it("keeps the server's shuffled order and adds local hits after it", () => {
    const remote = [
      makeCard({ id: "b", createdAt: 1000 }),
      makeCard({ id: "c", createdAt: 3000 }),
      makeCard({ id: "a", createdAt: 2000 }),
    ];
    const local = [
      makeCard({ id: "cached", createdAt: 4000 }),
      makeCard({ id: "a", createdAt: 2000 }),
    ];
    const ids = (hasActiveSearch: boolean) =>
      mergeLocalAndRemoteSearchResults(
        remote,
        local,
        hasActiveSearch,
        "shuffle"
      ).map((card): string => card.id);
    expect(ids(true)).toEqual(["b", "c", "a", "cached"]);
    expect(ids(false)).toEqual(["b", "c", "a"]);
    expect(
      filterLocalCards(remote, { searchTerms: "", sort: "shuffle" }).map(
        (card): string => card.id
      )
    ).toEqual(["b", "c", "a"]);
  });

  it("reorders the shown library at once when the sort changes", () => {
    const shown = [
      makeCard({ id: "new", createdAt: 3000 }),
      makeCard({ id: "old", createdAt: 1000 }),
    ];
    expect(
      mergeLocalAndRemoteSearchResults(shown, [], false, "oldest").map(
        (card): string => card.id
      )
    ).toEqual(["old", "new"]);
  });

  it("tokenizes and normalizes search terms", () => {
    expect(tokenizeSearchQuery("  Foo   BAR ")).toEqual(["foo", "bar"]);
  });

  it("trims configured punctuation without regex backtracking", () => {
    expect(tokenizeSearchQuery(`  !!!"Foo,"   [bar]...  `)).toEqual([
      "foo",
      "bar",
    ]);
    expect(classifySearchToken("(((#663399)))")).toEqual({
      kind: "hex",
      value: "#663399",
    });
  });

  it("classifies style/hue/hex/keyword tokens", () => {
    expect(classifySearchToken("vintage")).toEqual({
      kind: "style",
      value: "vintage",
    });
    expect(classifySearchToken("violet")).toEqual({
      kind: "hue",
      value: "purple",
    });
    expect(classifySearchToken("663399")).toEqual({
      kind: "hex",
      value: "#663399",
    });
    for (const word of ["4411", "bed", "cafe", "add", "12345678"]) {
      expect(classifySearchToken(word)).toEqual({
        kind: "keyword",
        value: word,
      });
    }
    expect(classifySearchToken("#fff")).toEqual({
      kind: "hex",
      value: "#FFFFFF",
    });
    expect(classifySearchToken("mytag")).toEqual({
      kind: "keyword",
      value: "mytag",
    });
  });

  it("resolves quick commands", () => {
    expect(resolveQuickSearchCommand("favorites")).toBe("favorites");
    expect(resolveQuickSearchCommand("favorite")).toBe("favorites");
    expect(resolveQuickSearchCommand("trash")).toBe("trash");
    expect(resolveQuickSearchCommand("other")).toBeNull();
  });

  it("builds searchable text from core fields and tags", () => {
    const card = makeCard({
      content: "Hello",
      notes: "World",
      tags: ["Alpha"],
      aiTags: ["Beta"],
    });

    const text = buildSearchableText(card);
    expect(text).toContain("hello");
    expect(text).toContain("world");
    expect(text).toContain("alpha");
    expect(text).toContain("beta");
  });

  // A list never carries image text (`hasOcrText` says it exists), so only
  // the server matches it.
  it.each(CARD_SEARCH_TEXT_FIELDS.filter((field) => field !== "aiOcrText"))(
    "finds a card by a word only in its %s, as the server does",
    (field) => {
      const card = makeCard({ id: field, [field]: "Kestrel sighting" });
      expect(filterLocalCards([card], { searchTerms: "kestrel" })).toEqual([
        card,
      ]);
    }
  );

  it("matches an edited card by its new text, not its old", () => {
    const card = makeCard({ id: "edited", notes: "before" });
    expect(filterLocalCards([card], { searchTerms: "before" })).toHaveLength(1);

    const edited = { ...card, notes: "after" };
    expect(filterLocalCards([edited], { searchTerms: "before" })).toEqual([]);
    expect(filterLocalCards([edited], { searchTerms: "after" })).toEqual([
      edited,
    ]);
    expect(
      filterLocalCards([edited], { searchTerms: '"after"' }).map(
        ({ id }): string => id
      )
    ).toEqual(["edited"]);
  });

  it("filters by search terms across fields", () => {
    const cards = [
      makeCard({
        id: "1",
        content: "Alpha beta",
        createdAt: 1,
        updatedAt: 1,
      }),
      makeCard({
        id: "2",
        notes: "Gamma",
        createdAt: 2,
        updatedAt: 2,
      }),
    ];

    const results = filterLocalCards(cards, { searchTerms: "beta" });
    expect(results.map((card): string => card.id)).toEqual(["1"]);
  });

  it("respects type, favorites, and trash filters", () => {
    const cards = [
      makeCard({
        id: "1",
        type: "link",
        isFavorited: true,
        createdAt: 2,
        updatedAt: 2,
      }),
      makeCard({
        id: "2",
        type: "text",
        isFavorited: true,
        createdAt: 1,
        updatedAt: 1,
      }),
      makeCard({
        id: "3",
        type: "link",
        isDeleted: true,
        createdAt: 3,
        updatedAt: 3,
      }),
    ];

    const results = filterLocalCards(cards, {
      types: ["link"],
      favoritesOnly: true,
      showTrashOnly: false,
    });
    expect(results.map((card): string => card.id)).toEqual(["1"]);

    const trashResults = filterLocalCards(cards, {
      showTrashOnly: true,
    });
    expect(trashResults.map((card): string => card.id)).toEqual(["3"]);
  });

  it("filters by normalized visual style on image and video cards", () => {
    const cards = [
      makeCard({
        id: "1",
        type: "image",
        visualStyles: ["vintage"],
        createdAt: 10,
        updatedAt: 10,
      }),
      makeCard({
        id: "2",
        type: "palette",
        visualStyles: ["vintage"],
        createdAt: 9,
        updatedAt: 9,
      }),
      makeCard({
        id: "3",
        type: "video",
        visualStyles: ["vintage"],
        createdAt: 8,
        updatedAt: 8,
      }),
    ];

    const results = filterLocalCards(cards, {
      styleFilters: ["  Vintage  "],
    });
    expect(results.map((card): string => card.id)).toEqual(["1", "3"]);
  });

  it("matches the new styles and their aliases", () => {
    const cards = [
      makeCard({ id: "1", type: "image", visualStyles: ["hand-drawn"] }),
      makeCard({ id: "2", type: "image", visualStyles: ["3d"] }),
    ];

    expect(
      filterLocalCards(cards, { styleFilters: ["lineart"] }).map(
        (card): string => card.id
      )
    ).toEqual(["1"]);
    expect(
      filterLocalCards(cards, { styleFilters: ["3D"] }).map(
        (card): string => card.id
      )
    ).toEqual(["2"]);
  });

  it("filters by normalized hue and hex on image, palette and video cards", () => {
    const cards = [
      makeCard({
        id: "1",
        type: "image",
        colorHues: ["purple"],
        colorHexes: ["#663399"],
        createdAt: 3,
        updatedAt: 3,
      }),
      makeCard({
        id: "2",
        type: "palette",
        colorHues: ["purple"],
        colorHexes: ["#663399"],
        createdAt: 2,
        updatedAt: 2,
      }),
      makeCard({
        id: "3",
        type: "text",
        colorHues: ["purple"],
        colorHexes: ["#663399"],
        createdAt: 1,
        updatedAt: 1,
      }),
      makeCard({
        id: "4",
        type: "video",
        colorHues: ["purple"],
        colorHexes: ["#663399"],
        createdAt: 0,
        updatedAt: 0,
      }),
    ];

    const results = filterLocalCards(cards, {
      hueFilters: ["violet"],
      hexFilters: ["663399"],
    });
    expect(results.map((card): string => card.id)).toEqual(["1", "2", "4"]);
  });

  it("combines type, tag, and trash filters without leaking active cards", () => {
    const cards = [
      makeCard({
        id: "active-link",
        type: "link",
        tags: ["prod"],
        createdAt: 3,
        updatedAt: 3,
      }),
      makeCard({
        id: "trashed-link",
        type: "link",
        tags: ["prod"],
        isDeleted: true,
        createdAt: 2,
        updatedAt: 2,
      }),
      makeCard({
        id: "trashed-text",
        type: "text",
        tags: ["prod"],
        isDeleted: true,
        createdAt: 1,
        updatedAt: 1,
      }),
    ];

    const results = filterLocalCards(cards, {
      types: ["link"],
      searchTerms: "prod",
      showTrashOnly: true,
    });
    expect(results.map((card): string => card.id)).toEqual(["trashed-link"]);
  });

  it("updates local cache by id+updatedAt and enforces max size", () => {
    const current = [
      makeCard({
        id: "1",
        createdAt: 3,
        updatedAt: 3,
      }),
      makeCard({
        id: "2",
        createdAt: 2,
        updatedAt: 2,
      }),
    ];
    const incoming = [
      makeCard({
        id: "2",
        createdAt: 2,
        updatedAt: 4,
      }),
      makeCard({
        id: "3",
        createdAt: 1,
        updatedAt: 1,
      }),
    ];

    const next = mergeCardsIntoLocalSearchCache(current, incoming, 2);
    expect(next.map((card): string => card.id)).toEqual(["1", "2"]);
    expect(next.find((card) => card.id === "2")?.updatedAt).toBe(4);
  });

  it("drops cached cards that the same remote query stopped returning", () => {
    const cache = [
      makeCard({ id: "kept", content: "design" }),
      makeCard({ id: "deleted", content: "design" }),
      makeCard({ id: "other-query", content: "design" }),
    ];
    const previousRemoteIds = new Set(["kept", "deleted"]);
    const nextRemote = [makeCard({ id: "kept", content: "design" })];

    const next = pruneCardsMissingFromRemote(
      cache,
      previousRemoteIds,
      nextRemote
    );

    expect(next.map((card): string => card.id)).toEqual([
      "kept",
      "other-query",
    ]);
    expect(
      filterLocalCards(next, { searchTerms: "design" }).map(
        (card): string => card.id
      )
    ).not.toContain("deleted");
  });

  it("keeps the cache untouched when no remote card went missing", () => {
    const cache = [makeCard({ id: "a" }), makeCard({ id: "b" })];
    const next = pruneCardsMissingFromRemote(cache, new Set(["a"]), [
      makeCard({ id: "a" }),
      makeCard({ id: "c" }),
    ]);
    expect(next).toBe(cache);
  });
});

describe("filterLocalCards qualifiers", () => {
  const cards = [
    makeCard({
      id: "repo",
      type: "link",
      content: "Design system repo",
      url: "https://www.github.com/acme/ds",
      tags: ["Design"],
      createdAt: 4,
    }),
    makeCard({
      id: "fav",
      type: "link",
      content: "System design blog",
      url: "https://blog.example.com",
      tags: ["design", "writing"],
      isFavorited: true,
      createdAt: 3,
    }),
    makeCard({
      id: "note",
      content: "design system notes",
      tags: ["design"],
      createdAt: 2,
    }),
    makeCard({
      id: "archived",
      type: "link",
      content: "Old repo",
      url: "https://github.com/old",
      isArchived: true,
      createdAt: 1,
    }),
  ];
  const ids = (searchTerms: string, showTrashOnly = false) =>
    filterLocalCards([...cards], { searchTerms, showTrashOnly }).map(
      (card): string => card.id
    );

  it.each([
    ["site:github.com", ["repo"]],
    ["site:GITHUB.com is:archived", ["archived"]],
    ['"design system"', ["repo", "note"]],
    ["tag:design tag:writing", ["fav"]],
    ["#design type:text", ["note"]],
    ["is:fav", ["fav"]],
    ["type:links design", ["repo", "fav"]],
    ["foo:bar", []],
    ['"design writing"', []],
  ])("%s", (searchTerms: string, expected: string[]) => {
    expect(ids(searchTerms)).toEqual(expected);
  });
});

describe("filterLocalCards price:", () => {
  const priced = (
    id: string,
    price: { amount: number; currency?: string } | undefined,
    createdAt: number,
    overrides: CardOverrides = {}
  ) =>
    makeCard({
      id,
      type: "link",
      content: `${id} lamp`,
      url: `https://shop.example/${id}`,
      linkCategory: "product",
      linkPrice: price ? { amount: price.amount } : null,
      createdAt,
      ...overrides,
    });
  const cards = [
    priced("cheap", { amount: 9.99, currency: "USD" }, 6),
    priced("mid", { amount: 50, currency: "EUR" }, 5),
    priced("pricey", { amount: 1299, currency: "JPY" }, 4),
    priced("free", { amount: 0 }, 3),
    priced("unpriced", undefined, 2),
    priced("note", { amount: 5 }, 1, { type: "text" }),
  ];
  const ids = (searchTerms: string) =>
    filterLocalCards([...cards], { searchTerms }).map(
      (card): string => card.id
    );

  it.each([
    ["price:<50", ["cheap", "free"]],
    ["price:<=50", ["cheap", "mid", "free"]],
    ["price:>50", ["pricey"]],
    ["price:>=50", ["mid", "pricey"]],
    ["price:=0", ["free"]],
    ["price:>5 price:<100", ["cheap", "mid"]],
    ["price:<100 price:>200", []],
    ["price:<1 lamp", ["free"]],
    ["price:<100 type:image", []],
    ["price:abc", []],
  ])("%s", (searchTerms: string, expected: string[]) => {
    expect(ids(searchTerms)).toEqual(expected);
  });
});

describe("filterLocalCards is:done, is:todo and is:gone", () => {
  const link = (
    id: string,
    category: string | undefined,
    createdAt: number,
    overrides: CardOverrides = {}
  ) =>
    makeCard({
      id,
      type: "link",
      content: `${id} link`,
      url: `https://example.com/${id}`,
      linkCategory: category ?? null,
      createdAt,
      ...overrides,
    });
  const cards = [
    link("read", "article", 7, { completedAt: 1 }),
    link("unread", "article", 6),
    link("film", "movie", 5, { goneAt: 1 }),
    link("repo", "repo", 4),
    link("pending", undefined, 3),
    link("archived-done", "book", 2, { completedAt: 1, isArchived: true }),
    makeCard({
      id: "note",
      content: "note link",
      completedAt: 1,
      createdAt: 1,
    }),
  ];
  const ids = (searchTerms: string, showArchivedOnly = false) =>
    filterLocalCards([...cards], { searchTerms, showArchivedOnly }).map(
      (card): string => card.id
    );

  it.each([
    ["is:done", ["read"]],
    ["is:todo", ["unread", "film"]],
    ["is:todo film", ["film"]],
    ["is:done is:todo", []],
    ["is:todo type:image", []],
    ["is:gone", ["film"]],
    ["is:gone is:done", []],
    ["-is:gone is:todo", ["unread"]],
  ])("%s", (searchTerms: string, expected: string[]) => {
    expect(ids(searchTerms)).toEqual(expected);
  });

  it("is:done in Archive lists the archived done links", () => {
    expect(ids("is:done", true)).toEqual(["archived-done"]);
  });
});

describe("filterLocalCards textMatchedByServer", () => {
  it("keeps a highlighted card the server matched by its highlights", () => {
    const article = makeCard({
      id: "article",
      type: "link",
      content: "https://collabfund.com/money",
      highlightCount: 1,
    });
    const plain = makeCard({
      id: "plain",
      type: "link",
      content: "https://a.example",
    });
    const ids = (cards: LocalSearchCard[]) => cards.map((card) => card.id);
    expect(
      ids(
        filterLocalCards([article, plain], {
          searchTerms: "compounding",
          textMatchedByServer: true,
        })
      )
    ).toEqual(["article"]);
  });

  it("keeps cards the server matched by text the client lacks; other filters still apply", () => {
    const pdf = makeCard({
      id: "pdf",
      type: "document",
      content: "supplier-review.pdf",
      hasFileText: true,
      createdAt: 2,
    });
    const archived = makeCard({
      id: "archived",
      type: "document",
      content: "old.pdf",
      hasFileText: true,
      isArchived: true,
      createdAt: 1,
    });
    const ids = (cards: LocalSearchCard[]) =>
      cards.map((card): string => card.id);
    expect(
      ids(filterLocalCards([pdf, archived], { searchTerms: "kestrel" }))
    ).toEqual([]);
    expect(
      ids(
        filterLocalCards([pdf, archived], {
          searchTerms: '"net 30 days" type:document',
          textMatchedByServer: true,
        })
      )
    ).toEqual(["pdf"]);
    expect(
      ids(
        filterLocalCards([pdf], {
          searchTerms: "kestrel type:image",
          textMatchedByServer: true,
        })
      )
    ).toEqual([]);
  });

  it("keeps a card the server matched by meaning, without its words", () => {
    const armchair = {
      ...makeCard({ id: "armchair", content: "Armchair by a window" }),
      matchedByMeaning: true as const,
    };
    const ids = (textMatchedByServer: boolean) =>
      filterLocalCards([armchair], {
        searchTerms: "cozy reading nook",
        textMatchedByServer,
      }).map((card): string => card.id);
    expect(ids(true)).toEqual(["armchair"]);
    expect(ids(false)).toEqual([]);
  });

  it("keeps a card whose transcript the list left out", () => {
    const episode = makeCard({
      id: "episode",
      type: "audio",
      hasTranscript: true,
    });
    const ids = (textMatchedByServer: boolean) =>
      filterLocalCards([episode], {
        searchTerms: "hermit crab",
        textMatchedByServer,
      }).map((card): string => card.id);
    expect(ids(true)).toEqual(["episode"]);
    expect(ids(false)).toEqual([]);
  });

  it("keeps a card whose image text the list left out, for words and text:", () => {
    const receipt = {
      ...makeCard({ id: "receipt", type: "image" }),
      hasOcrText: true as const,
    };
    const ids = (searchTerms: string, textMatchedByServer: boolean) =>
      filterLocalCards([receipt], { searchTerms, textMatchedByServer }).map(
        (card): string => card.id
      );
    expect(ids("invoice", true)).toEqual(["receipt"]);
    expect(ids('text:"invoice 4411"', true)).toEqual(["receipt"]);
    expect(ids('text:"invoice 4411"', false)).toEqual([]);
    expect(ids('text:"invoice 4411" type:video', true)).toEqual([]);
  });

  it("still checks every word on cards without file text", () => {
    const note = makeCard({ id: "note", content: "matrix-17" });
    expect(
      filterLocalCards([note], {
        searchTerms: "matrix-17-missing",
        textMatchedByServer: true,
      }).map((card): string => card.id)
    ).toEqual([]);
  });
});

describe("filterLocalCards hidden cards", () => {
  const cards = [
    makeCard({ id: "shown", content: "beach", tags: ["trip"] }),
    makeCard({
      id: "flagged",
      content: "beach",
      tags: ["Secret"],
      isHidden: true,
    }),
    makeCard({ id: "unflagged", content: "beach", tags: [" HIDDEN "] }),
    makeCard({ id: "ai-only", content: "beach", aiTags: ["hidden"] }),
  ];
  const ids = (filters: Parameters<typeof filterLocalCards>[1]) =>
    filterLocalCards(cards, filters)
      .map((card) => String(card.id))
      .sort();

  it("drops them from instant results", () => {
    expect(ids({})).toEqual(["ai-only", "shown"]);
    expect(ids({ searchTerms: "beach" })).toEqual(["ai-only", "shown"]);
    expect(ids({ searchTerms: "secret" })).toEqual([]);
  });

  it("keeps them when a searched tag is a reserved one", () => {
    expect(ids({ searchTerms: "#secret" })).toEqual(["flagged"]);
    expect(ids({ searchTerms: "tag:hidden beach" })).toEqual([
      "ai-only",
      "unflagged",
    ]);
    expect(ids({ tag: "Secret" })).toEqual(["flagged"]);
  });

  describe("search operators", () => {
    const cards = [
      makeCard({ id: "design", content: "Design system", tags: ["inspo"] }),
      makeCard({ id: "figma", content: "Design in Figma", tags: ["inspo"] }),
      makeCard({
        id: "image",
        content: "Moodboard",
        tags: ["inspo"],
        type: "image",
      }),
      makeCard({ id: "fonts", content: "Inter", tags: ["Fonts"] }),
      makeCard({ id: "type", content: "Serif", tags: ["type"] }),
      makeCard({
        id: "github",
        content: "Repo",
        type: "link",
        url: "https://github.com/teak",
      }),
      makeCard({
        id: "gitlab",
        content: "Repo",
        type: "link",
        url: "https://www.gitlab.com/teak",
      }),
      makeCard({
        id: "github-archived",
        content: "Old repo",
        isArchived: true,
        type: "link",
        url: "https://github.com/old",
      }),
      makeCard({ id: "hidden", content: "Diary", tags: ["hidden", "type"] }),
    ];
    const ids = (searchTerms: string, filters = {}) =>
      filterLocalCards(cards, { searchTerms, ...filters })
        .map((card): string => card.id)
        .sort();

    it.each([
      ["design -figma", ["design"]],
      ["#inspo -type:image", ["design", "figma"]],
      ["tag:fonts OR tag:type", ["fonts", "type"]],
      [
        "(site:github.com OR site:gitlab.com) -is:archived",
        ["github", "gitlab"],
      ],
      ["-tag:hidden diary", []],
      ["type:image -type:image", []],
      // Lowercase "or" is a word every card must have.
      ["inter or serif", []],
    ] as const)("%s", (query, expected) => {
      expect(ids(query)).toEqual([...expected].sort());
    });

    it("a hidden card shows only through the OR branch that names its tag", () => {
      expect(ids("tag:hidden OR tag:fonts")).toEqual(["fonts", "hidden"]);
      expect(ids("tag:type OR tag:fonts")).toEqual(["fonts", "type"]);
      expect(ids("(tag:hidden is:fav) OR tag:type")).toEqual(["type"]);
    });

    it("is:archived inside an OR reads archived cards too", () => {
      expect(ids("site:github.com (is:archived OR repo)")).toEqual([
        "github",
        "github-archived",
      ]);
    });

    it("a cached card without its full text waits for the server on words", () => {
      const pdf = makeCard({
        id: "pdf",
        content: "Quarterly report",
        hasFileText: true,
      });
      const note = makeCard({ id: "note", content: "Team lunch" });
      const ids = (searchTerms: string, filters = {}) =>
        filterLocalCards([pdf, note], { searchTerms, ...filters }).map(
          (card): string => card.id
        );
      expect(ids("-confidential")).toEqual(["note"]);
      expect(ids("-tag:old")).toEqual(["pdf", "note"]);
      expect(ids("-confidential", { textMatchedByServer: true })).toEqual([
        "pdf",
        "note",
      ]);
    });

    it("a cached image without its text waits for the server on text:", () => {
      const scan = {
        ...makeCard({ id: "scan", content: "Scanned memo", type: "image" }),
        hasOcrText: true as const,
      };
      const note = makeCard({ id: "note", content: "Team lunch" });
      const ids = (searchTerms: string) =>
        filterLocalCards([scan, note], { searchTerms }).map(
          (card): string => card.id
        );
      expect(ids("-text:confidential")).toEqual(["note"]);
      expect(ids("-tag:old")).toEqual(["scan", "note"]);
    });

    it("a card link reads as its title, as on the server", () => {
      const linked = makeCard({
        id: "linked",
        content: "See [[Plan|teak:abcdefghijklmnop]] first",
      });
      const ids = (searchTerms: string) =>
        filterLocalCards([linked], { searchTerms }).map(
          (match): string => match.id
        );
      expect(ids("-teak")).toEqual(["linked"]);
      expect(ids("-abcdefghijklmnop")).toEqual(["linked"]);
      expect(ids("plan OR tag:x")).toEqual(["linked"]);
      expect(ids("plan")).toEqual(["linked"]);
    });

    it("a phrase in an expression never spans two fields", () => {
      const card = makeCard({
        id: "split",
        content: "secret",
        notes: "project",
      });
      const whole = makeCard({ id: "whole", content: "secret project" });
      const ids = (searchTerms: string) =>
        filterLocalCards([card, whole], { searchTerms }).map(
          (match): string => match.id
        );
      expect(ids('"secret project" OR tag:keep')).toEqual(["whole"]);
      expect(ids('-"secret project"')).toEqual(["split"]);
    });

    it("a card the server matched keeps its folder answer", () => {
      expect(ids("-folder:Inbox", { textMatchedByServer: true })).toHaveLength(
        7
      );
      // The cache can't tell, so nothing passes there.
      expect(ids("-folder:Inbox")).toEqual([]);
    });
  });
});
