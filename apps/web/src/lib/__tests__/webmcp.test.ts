import { describe, expect, test } from "bun:test";
import type { Id } from "@teak/convex/_generated/dataModel";
import {
  normalizeCreateToolInput,
  normalizeSearchToolInput,
  normalizeTagsToolInput,
  registerTeakWebMcpTools,
  toWebMcpCardDetail,
  toWebMcpCardSummary,
  type WebMcpCardInput,
  type WebMcpModelContext,
  type WebMcpQueryDeps,
  type WebMcpToolDefinition,
} from "../webmcp";

const cardId = (value: string) => value as Id<"cards">;

const cardFixture = ({
  _id = "jd7abc123",
  ...overrides
}: Omit<Partial<WebMcpCardInput>, "_id"> & { _id?: string } = {}) => ({
  content: "A note about mechanical keyboards.",
  type: "text",
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_100_000,
  ...overrides,
  _id: cardId(_id),
});

describe("webmcp search input normalization", () => {
  test("defaults an omitted input to recent cards with the default limit", () => {
    expect(normalizeSearchToolInput(undefined)).toEqual({ limit: 20 });
  });

  test("trims the query and drops blank queries", () => {
    expect(normalizeSearchToolInput({ q: "  keyboards  " })).toEqual({
      q: "keyboards",
      limit: 20,
    });
    expect(normalizeSearchToolInput({ q: "   " })).toEqual({ limit: 20 });
  });

  test("clamps the limit into range", () => {
    expect(normalizeSearchToolInput({ limit: 0 }).limit).toBe(1);
    expect(normalizeSearchToolInput({ limit: 999 }).limit).toBe(50);
    expect(normalizeSearchToolInput({ limit: 5 }).limit).toBe(5);
  });

  test("rejects unknown card types and malformed fields", () => {
    expect(() => normalizeSearchToolInput("keyboards")).toThrow(/object/);
    expect(() => normalizeSearchToolInput({ q: 42 })).toThrow(/"q"/);
    expect(() => normalizeSearchToolInput({ type: "spreadsheet" })).toThrow(
      /"type"/
    );
    expect(() => normalizeSearchToolInput({ limit: 2.5 })).toThrow(/"limit"/);
    expect(() => normalizeSearchToolInput({ favorited: "yes" })).toThrow(
      /"favorited"/
    );
  });

  test("accepts filters", () => {
    expect(
      normalizeSearchToolInput({ type: "link", favorited: true, limit: 5 })
    ).toEqual({ limit: 5, type: "link", favorited: true });
  });
});

describe("webmcp create input normalization", () => {
  test("defaults the type to text and trims content", () => {
    expect(normalizeCreateToolInput({ content: "  hello  " })).toEqual({
      content: "hello",
      type: "text",
    });
  });

  test("accepts quote and link cards with optional fields", () => {
    expect(
      normalizeCreateToolInput({
        content: "wisdom",
        notes: " source ",
        tags: [" a ", "", "b"],
        type: "quote",
        url: " https://example.com ",
      })
    ).toEqual({
      content: "wisdom",
      notes: "source",
      tags: ["a", "b"],
      type: "quote",
      url: "https://example.com",
    });
  });

  test("rejects blank content and unsupported types", () => {
    expect(() => normalizeCreateToolInput({})).toThrow(/"content"/);
    expect(() => normalizeCreateToolInput({ content: "   " })).toThrow(
      /"content"/
    );
    expect(() =>
      normalizeCreateToolInput({ content: "x", type: "spreadsheet" })
    ).toThrow(/"type"/);
    expect(() =>
      normalizeCreateToolInput({ content: "x", type: "image" })
    ).toThrow(/"type"/);
    expect(() => normalizeCreateToolInput({ content: "x", tags: "a" })).toThrow(
      /"tags"/
    );
    expect(() => normalizeCreateToolInput(null)).toThrow(/object/);
  });
});

describe("webmcp tags input normalization", () => {
  test("trims the card id and cleans tag lists", () => {
    expect(
      normalizeTagsToolInput({ add: [" a ", ""], cardId: "  abc  " })
    ).toEqual({ add: ["a"], cardId: "abc", remove: [] });
  });

  test("rejects empty edits and overlapping lists", () => {
    expect(() => normalizeTagsToolInput({ cardId: "abc" })).toThrow(
      /add.*remove|empty/i
    );
    expect(() =>
      normalizeTagsToolInput({ add: [], cardId: "abc", remove: [] })
    ).toThrow(/add.*remove|empty/i);
    expect(() =>
      normalizeTagsToolInput({ add: ["a"], cardId: "abc", remove: ["a"] })
    ).toThrow(/both/i);
    expect(() =>
      normalizeTagsToolInput({ add: ["Work"], cardId: "abc", remove: ["work"] })
    ).toThrow(/both/i);
    expect(() => normalizeTagsToolInput({ add: ["a"] })).toThrow(/"cardId"/);
  });
});

describe("webmcp card shaping", () => {
  test("summarizes the fields agents need", () => {
    expect(
      toWebMcpCardSummary(
        cardFixture({
          url: "https://example.com",
          tags: ["setup"],
          metadataTitle: "Desk setup",
          isFavorited: true,
        })
      )
    ).toEqual({
      id: "jd7abc123",
      type: "text",
      title: "Desk setup",
      url: "https://example.com",
      excerpt: "A note about mechanical keyboards.",
      tags: ["setup"],
      isFavorited: true,
      isPinned: false,
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_100_000,
    });
  });

  test("truncates long excerpts and content", () => {
    const long = "x".repeat(9000);
    const summary = toWebMcpCardSummary(cardFixture({ content: long }));
    expect(summary.excerpt).toBe("x".repeat(280));

    const detail = toWebMcpCardDetail(cardFixture({ content: long }));
    expect(detail.content).toBe("x".repeat(8000));
    expect(detail.contentTruncated).toBe(true);
    expect(detail.notes).toBeNull();
  });

  test("keeps short content intact", () => {
    const detail = toWebMcpCardDetail(cardFixture({ notes: "buy switches" }));
    expect(detail.content).toBe("A note about mechanical keyboards.");
    expect(detail.contentTruncated).toBe(false);
    expect(detail.notes).toBe("buy switches");
  });
});

describe("webmcp tool registration", () => {
  const setup = () => {
    const registered: WebMcpToolDefinition[] = [];
    const modelContext: WebMcpModelContext = {
      registerTool: (tool) => {
        registered.push(tool);
        return Promise.resolve();
      },
    };
    const unusedDeps: WebMcpQueryDeps = {
      createCard: () => Promise.reject(new Error("unexpected createCard")),
      editCardTags: () => Promise.reject(new Error("unexpected tag edit")),
      getCard: () => Promise.resolve(null),
      searchCards: () => Promise.resolve([]),
      setCardFavorite: () => Promise.reject(new Error("unexpected favorite")),
      setCardPinned: () => Promise.reject(new Error("unexpected pin")),
    };
    return { modelContext, registered, unusedDeps };
  };

  test("every tool refuses what its own schema refuses, naming the field", async () => {
    const { modelContext, registered, unusedDeps } = setup();
    await registerTeakWebMcpTools(modelContext, unusedDeps, {
      logger: () => undefined,
    });
    interface Property {
      enum?: unknown[];
      type: string;
    }
    const fits = (property: Property) =>
      property.type === "boolean" ? true : "abc";
    const misfit = (property: Property) => {
      if (property.enum) {
        return "not-a-choice";
      }
      return (
        { array: "a", boolean: "yes", integer: 2.5, string: 42 } as Record<
          string,
          unknown
        >
      )[property.type];
    };
    const signal = new AbortController().signal;
    for (const tool of registered) {
      const properties = tool.inputSchema.properties as Record<
        string,
        Property
      >;
      const required = tool.inputSchema.required ?? [];
      const valid = Object.fromEntries(
        required.map((name) => [name, fits(properties[name] as Property)])
      );
      for (const [name, property] of Object.entries(properties)) {
        await expect(
          tool.execute({ ...valid, [name]: misfit(property) }, { signal })
        ).rejects.toThrow(`"${name}"`);
      }
      for (const name of required) {
        const { [name]: _missing, ...rest } = valid;
        await expect(tool.execute(rest, { signal })).rejects.toThrow(
          `"${name}"`
        );
      }
    }
  });

  test("create execute reports a missing read-back instead of echoing", async () => {
    const { modelContext, registered, unusedDeps } = setup();
    const fakeSignal = new AbortController().signal;

    await registerTeakWebMcpTools(
      modelContext,
      {
        ...unusedDeps,
        createCard: () => Promise.resolve(cardId("new-id")),
        getCard: () => Promise.resolve(null),
      },
      { logger: () => undefined }
    );

    await expect(
      registered[2].execute({ content: "hello" }, { signal: fakeSignal })
    ).rejects.toThrow(/could not be read back/);
  });

  test("reads reject when the execution signal aborts", async () => {
    const { modelContext, registered, unusedDeps } = setup();
    let calls = 0;

    await registerTeakWebMcpTools(
      modelContext,
      {
        ...unusedDeps,
        searchCards: () => {
          calls += 1;
          return new Promise(() => undefined);
        },
      },
      { logger: () => undefined }
    );

    const controller = new AbortController();
    const pending = registered[0].execute(
      { q: "keyboards" },
      { signal: controller.signal }
    );
    controller.abort();
    await expect(pending).rejects.toThrow(/cancelled/);
    expect(calls).toBe(1);
  });

  test("executes refuse to start on an already-aborted signal", async () => {
    const { modelContext, registered, unusedDeps } = setup();
    let creates = 0;
    let searches = 0;

    await registerTeakWebMcpTools(
      modelContext,
      {
        ...unusedDeps,
        createCard: () => {
          creates += 1;
          return Promise.resolve(cardId("new-id"));
        },
        searchCards: () => {
          searches += 1;
          return Promise.resolve([]);
        },
      },
      { logger: () => undefined }
    );

    const controller = new AbortController();
    controller.abort();
    await expect(
      registered[0].execute({ q: "x" }, { signal: controller.signal })
    ).rejects.toThrow(/cancelled/);
    await expect(
      registered[2].execute({ content: "x" }, { signal: controller.signal })
    ).rejects.toThrow(/cancelled/);
    expect(searches).toBe(0);
    expect(creates).toBe(0);
  });
});
