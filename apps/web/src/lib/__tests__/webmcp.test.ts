import { describe, expect, test } from "bun:test";
import type { PublicApiOperationCall } from "@teak/api/contract";
import { teakV1Tools } from "@teak/api/mcp/catalog";
import { it } from "@teak/shared/testing/effectTest";
import { Effect, Result } from "effect";
import {
  checkTagsToolInput,
  registerTeakWebMcpTools,
  WEBMCP_CATALOG_TOOL_NAMES,
  WEBMCP_TAGS_TOOL_NAME,
  WEBMCP_TOOL_NAMES,
  type WebMcpDeps,
  type WebMcpModelContext,
  type WebMcpToolDefinition,
} from "../webmcp";

const signal = new AbortController().signal;

const setup = Effect.fnUntraced(function* (deps: Partial<WebMcpDeps> = {}) {
  const registered: WebMcpToolDefinition[] = [];
  const modelContext: WebMcpModelContext = {
    registerTool: (tool) => {
      registered.push(tool);
      return Promise.resolve();
    },
  };
  const reads: PublicApiOperationCall[] = [];
  const writes: PublicApiOperationCall[] = [];
  yield* registerTeakWebMcpTools(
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
  );
  const tool = (name: string) => {
    const found = registered.find((entry) => entry.name === name);
    if (!found) {
      throw new Error(`${name} was not registered`);
    }
    return found;
  };
  return { reads, registered, tool, writes };
});

describe("webmcp tools from the MCP catalog", () => {
  it.live(
    "registers the catalog's name, title, description and input schema",
    () =>
      Effect.gen(function* () {
        const { registered } = yield* setup();
        expect(registered.map((tool) => tool.name)).toEqual([
          ...WEBMCP_TOOL_NAMES,
        ]);
        for (const name of WEBMCP_CATALOG_TOOL_NAMES) {
          const catalog = teakV1Tools().find((entry) => entry.name === name);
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
      })
  );

  it.live("refuses input the catalog's schema refuses, naming the field", () =>
    Effect.gen(function* () {
      const { reads, tool, writes } = yield* setup();
      yield* Effect.promise(() =>
        expect(
          tool("teak_v1_get_card").execute({}, { signal })
        ).rejects.toThrow("`cardId`")
      );
      yield* Effect.promise(() =>
        expect(
          tool("teak_v1_set_card_favorite").execute(
            { cardId: "abc" },
            { signal }
          )
        ).rejects.toThrow("`isFavorited`")
      );
      yield* Effect.promise(() =>
        expect(
          tool("teak_v1_search_cards").execute({ limit: 2.5 }, { signal })
        ).rejects.toThrow("`limit`")
      );
      yield* Effect.promise(() =>
        expect(
          tool("teak_v1_create_card").execute({ cardType: "text" }, { signal })
        ).rejects.toThrow("`content`")
      );
      yield* Effect.promise(() =>
        expect(
          tool("teak_v1_create_card").execute({ content: "   " }, { signal })
        ).rejects.toThrow("`content`")
      );
      expect(reads).toEqual([]);
      expect(writes).toEqual([]);
    })
  );

  it.live("reads call the catalog's operation and shape its answer", () =>
    Effect.gen(function* () {
      const reads: PublicApiOperationCall[] = [];
      const { tool } = yield* setup({
        read: (call) => {
          reads.push(call);
          return Effect.succeed({
            items: [{ id: "a" }, { id: "b" }],
            pageInfo: { hasMore: false, nextCursor: null },
          });
        },
      });
      const result = yield* Effect.promise(() =>
        tool("teak_v1_search_cards").execute(
          { q: "keyboards", type: "link", limit: 5 },
          { signal }
        )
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
    })
  );

  it.live("writes go through the app's write path, never as reads", () =>
    Effect.gen(function* () {
      const { reads, tool, writes } = yield* setup();
      yield* Effect.promise(() =>
        tool("teak_v1_set_card_pinned").execute(
          { cardId: "abc", isPinned: true },
          { signal }
        )
      );
      expect(reads).toEqual([]);
      expect(writes).toEqual([
        {
          operationId: "setCardPinned",
          params: { cardId: "abc" },
          body: { isPinned: true },
        },
      ]);
    })
  );

  it.live("reads reject when the execution signal aborts", () =>
    Effect.gen(function* () {
      let calls = 0;
      const { tool } = yield* setup({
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
      yield* Effect.promise(() => expect(pending).rejects.toThrow(/cancelled/));
      expect(calls).toBe(1);
    })
  );

  it.live("tools refuse to start on an already-aborted signal", () =>
    Effect.gen(function* () {
      const { reads, tool, writes } = yield* setup();
      const controller = new AbortController();
      controller.abort();
      yield* Effect.promise(() =>
        expect(
          tool("teak_v1_list_cards").execute({}, { signal: controller.signal })
        ).rejects.toThrow(/cancelled/)
      );
      yield* Effect.promise(() =>
        expect(
          tool("teak_v1_create_card").execute(
            { content: "x" },
            { signal: controller.signal }
          )
        ).rejects.toThrow(/cancelled/)
      );
      expect(reads).toEqual([]);
      expect(writes).toEqual([]);
    })
  );
});

describe("webmcp tag tool", () => {
  test("trims the card id and cleans tag lists", () => {
    expect(checkTagsToolInput({ add: [" a ", ""], cardId: "  abc  " })).toEqual(
      Result.succeed({ add: ["a"], cardId: "abc", remove: [] })
    );
  });

  const refusal = (input: unknown) =>
    Result.match(checkTagsToolInput(input), {
      onFailure: ({ message }) => message,
      onSuccess: () => undefined,
    });

  test("rejects empty edits, overlapping lists and malformed fields", () => {
    expect(refusal({ cardId: "abc" })).toMatch(/add.*remove|empty/i);
    expect(refusal({ add: [], cardId: "abc", remove: [] })).toMatch(
      /add.*remove|empty/i
    );
    expect(refusal({ add: ["Work"], cardId: "abc", remove: ["work"] })).toMatch(
      /both/i
    );
    expect(refusal({ add: ["a"] })).toMatch(/"cardId"/);
    expect(refusal({ add: "a", cardId: "abc" })).toMatch(/"add"/);
    expect(refusal(null)).toMatch(/object/);
  });

  it.live("edits tags with the app's bulk edit and reads the card back", () =>
    Effect.gen(function* () {
      const edits: unknown[] = [];
      const reads: PublicApiOperationCall[] = [];
      const { tool } = yield* setup({
        editCardTags: (args) => {
          edits.push(args);
          return Effect.succeed({ failedIds: [] });
        },
        read: (call) => {
          reads.push(call);
          return Effect.succeed({ id: "abc", tags: ["b"] });
        },
      });
      const result = yield* Effect.promise(() =>
        tool(WEBMCP_TAGS_TOOL_NAME).execute(
          { add: ["b"], cardId: "abc", remove: ["a"] },
          { signal }
        )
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
    })
  );

  it.live("reports a card the edit could not reach as not found", () =>
    Effect.gen(function* () {
      const { tool } = yield* setup({
        editCardTags: () => Effect.succeed({ failedIds: ["abc"] }),
      });
      yield* Effect.promise(() =>
        expect(
          tool(WEBMCP_TAGS_TOOL_NAME).execute(
            { add: ["b"], cardId: "abc" },
            { signal }
          )
        ).rejects.toThrow(/not found/)
      );
    })
  );
});
