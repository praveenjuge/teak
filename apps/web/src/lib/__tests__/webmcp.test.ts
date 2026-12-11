import { describe, expect, test } from "bun:test";
import type { PublicApiOperationCall } from "@teak/api/contract";
import { TEAK_V1_TOOLS } from "@teak/api/mcp/catalog";
import { Effect } from "effect";
import {
  normalizeTagsToolInput,
  registerTeakWebMcpTools,
  WEBMCP_CATALOG_TOOL_NAMES,
  WEBMCP_TAGS_TOOL_NAME,
  WEBMCP_TOOL_NAMES,
  type WebMcpDeps,
  type WebMcpModelContext,
  type WebMcpToolDefinition,
} from "../webmcp";

const signal = new AbortController().signal;

const setup = async (deps: Partial<WebMcpDeps> = {}) => {
  const registered: WebMcpToolDefinition[] = [];
  const modelContext: WebMcpModelContext = {
    registerTool: (tool) => {
      registered.push(tool);
      return Promise.resolve();
    },
  };
  const reads: PublicApiOperationCall[] = [];
  const writes: PublicApiOperationCall[] = [];
  await Effect.runPromise(
    registerTeakWebMcpTools(
      modelContext,
      {
        editCardTags: () => Effect.fail(new Error("unexpected tag edit")),
        read: (call) => {
          reads.push(call);
          return Effect.succeed({});
        },
        write: (call) => {
          writes.push(call);
          return Effect.succeed(null);
        },
        ...deps,
      },
      { logger: () => undefined }
    )
  );
  const tool = (name: string) => {
    const found = registered.find((entry) => entry.name === name);
    if (!found) {
      throw new Error(`${name} was not registered`);
    }
    return found;
  };
  return { reads, registered, tool, writes };
};

describe("webmcp tools from the MCP catalog", () => {
  test("registers the catalog's name, title, description and input schema", async () => {
    const { registered } = await setup();
    expect(registered.map((tool) => tool.name)).toEqual([...WEBMCP_TOOL_NAMES]);
    for (const name of WEBMCP_CATALOG_TOOL_NAMES) {
      const catalog = TEAK_V1_TOOLS.find((entry) => entry.name === name);
      const tool = registered.find((entry) => entry.name === name);
      expect(tool?.title).toBe(catalog?.annotations.title);
      expect(tool?.description).toBe(catalog?.description);
      expect(tool?.inputSchema as unknown).toEqual(catalog?.inputSchema);
      expect(tool?.annotations).toEqual(
        catalog?.annotations.readOnlyHint
          ? { readOnlyHint: true, untrustedContentHint: true }
          : { consequentialHint: true }
      );
    }
  });

  test("refuses input the catalog's schema refuses, naming the field", async () => {
    const { reads, tool, writes } = await setup();
    await expect(
      tool("teak_v1_get_card").execute({}, { signal })
    ).rejects.toThrow("`cardId`");
    await expect(
      tool("teak_v1_set_card_favorite").execute({ cardId: "abc" }, { signal })
    ).rejects.toThrow("`isFavorited`");
    await expect(
      tool("teak_v1_search_cards").execute({ limit: 2.5 }, { signal })
    ).rejects.toThrow("`limit`");
    await expect(
      tool("teak_v1_create_card").execute({ cardType: "text" }, { signal })
    ).rejects.toThrow("`content`");
    expect(reads).toEqual([]);
    expect(writes).toEqual([]);
  });

  test("reads call the catalog's operation and shape its answer", async () => {
    const reads: PublicApiOperationCall[] = [];
    const { tool } = await setup({
      read: (call) => {
        reads.push(call);
        return Effect.succeed({
          items: [{ id: "a" }, { id: "b" }],
          pageInfo: { hasMore: false, nextCursor: null },
        });
      },
    });
    const result = await tool("teak_v1_search_cards").execute(
      { q: "keyboards", type: "link", limit: 5 },
      { signal }
    );
    expect(result).toEqual({
      items: [{ id: "a" }, { id: "b" }],
      total: 2,
      pageInfo: { hasMore: false, nextCursor: null },
    });
    expect(reads).toEqual([
      {
        operationId: "listCards",
        query: {
          q: "keyboards",
          type: "link",
          limit: 5,
          include: "content,metadata",
        },
      },
    ]);
  });

  test("writes go through the app's write path, never as reads", async () => {
    const { reads, tool, writes } = await setup();
    await tool("teak_v1_set_card_pinned").execute(
      { cardId: "abc", isPinned: true },
      { signal }
    );
    expect(reads).toEqual([]);
    expect(writes).toEqual([
      {
        operationId: "setCardPinned",
        params: { cardId: "abc" },
        body: { isPinned: true },
      },
    ]);
  });

  test("reads reject when the execution signal aborts", async () => {
    let calls = 0;
    const { tool } = await setup({
      read: () => {
        calls += 1;
        return Effect.never;
      },
    });
    const controller = new AbortController();
    const pending = tool("teak_v1_search_cards").execute(
      { q: "keyboards" },
      { signal: controller.signal }
    );
    controller.abort();
    await expect(pending).rejects.toThrow(/cancelled/);
    expect(calls).toBe(1);
  });

  test("tools refuse to start on an already-aborted signal", async () => {
    const { reads, tool, writes } = await setup();
    const controller = new AbortController();
    controller.abort();
    await expect(
      tool("teak_v1_list_cards").execute({}, { signal: controller.signal })
    ).rejects.toThrow(/cancelled/);
    await expect(
      tool("teak_v1_create_card").execute(
        { content: "x" },
        { signal: controller.signal }
      )
    ).rejects.toThrow(/cancelled/);
    expect(reads).toEqual([]);
    expect(writes).toEqual([]);
  });
});

describe("webmcp tag tool", () => {
  test("trims the card id and cleans tag lists", () => {
    expect(
      normalizeTagsToolInput({ add: [" a ", ""], cardId: "  abc  " })
    ).toEqual({ add: ["a"], cardId: "abc", remove: [] });
  });

  test("rejects empty edits, overlapping lists and malformed fields", () => {
    expect(() => normalizeTagsToolInput({ cardId: "abc" })).toThrow(
      /add.*remove|empty/i
    );
    expect(() =>
      normalizeTagsToolInput({ add: [], cardId: "abc", remove: [] })
    ).toThrow(/add.*remove|empty/i);
    expect(() =>
      normalizeTagsToolInput({ add: ["Work"], cardId: "abc", remove: ["work"] })
    ).toThrow(/both/i);
    expect(() => normalizeTagsToolInput({ add: ["a"] })).toThrow(/"cardId"/);
    expect(() => normalizeTagsToolInput({ add: "a", cardId: "abc" })).toThrow(
      /"add"/
    );
    expect(() => normalizeTagsToolInput(null)).toThrow(/object/);
  });

  test("edits tags with the app's bulk edit and reads the card back", async () => {
    const edits: unknown[] = [];
    const reads: PublicApiOperationCall[] = [];
    const { tool } = await setup({
      editCardTags: (args) => {
        edits.push(args);
        return Effect.succeed({ failedIds: [] });
      },
      read: (call) => {
        reads.push(call);
        return Effect.succeed({ id: "abc", tags: ["b"] });
      },
    });
    const result = await tool(WEBMCP_TAGS_TOOL_NAME).execute(
      { add: ["b"], cardId: "abc", remove: ["a"] },
      { signal }
    );
    expect(result).toEqual({ id: "abc", tags: ["b"] });
    expect(edits).toEqual([
      { action: "addTags", cardId: "abc", tags: ["b"] },
      { action: "removeTags", cardId: "abc", tags: ["a"] },
    ]);
    expect(reads).toEqual([
      {
        operationId: "getCard",
        params: { cardId: "abc" },
        query: { includeTrashed: true },
      },
    ]);
  });

  test("reports a card the edit could not reach as not found", async () => {
    const { tool } = await setup({
      editCardTags: () => Effect.succeed({ failedIds: ["abc"] }),
    });
    await expect(
      tool(WEBMCP_TAGS_TOOL_NAME).execute(
        { add: ["b"], cardId: "abc" },
        { signal }
      )
    ).rejects.toThrow(/not found/);
  });
});
