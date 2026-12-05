import { describe, expect, mock, spyOn, test } from "bun:test";
import { callTeakV1Tool } from "../../mcp/tools";
import { TEAK_V1_TOOLS } from "../../shared/mcp/catalog";
import type { PublicApiToolExecutor } from "../../shared/mcp/tools";
import * as posthog from "../../telemetry/posthog";

import {
  type HttpCall,
  httpMock,
  mcpRequest,
  respondWith,
  setUpMcpEnv,
  TEST_AUTHORIZATION,
} from "../helpers/mcp.test-utils";

setUpMcpEnv();

describe("MCP tools", () => {
  test("tools that lose data for good are marked destructive", () => {
    // A client may run a non-destructive write without asking first.
    const destructive = TEAK_V1_TOOLS.filter(
      (entry) => entry.annotations.destructiveHint
    ).map((entry) => entry.name);
    expect(destructive).toEqual(
      expect.arrayContaining([
        "teak_v1_merge_tags",
        "teak_v1_reset_card_thumbnail",
        "teak_v1_delete_tag",
        "teak_v1_delete_card",
      ])
    );
  });

  test("forwards MCP tools to the injected v1 executor", async () => {
    const captured: Array<{
      path: string;
      method: string;
      authorization: string | null;
      body?: unknown;
      query?: Record<string, unknown>;
    }> = [];
    const executor = respondWith((operation: HttpCall) => {
      captured.push({
        path: operation.path,
        method: operation.method,
        authorization: new Headers(operation.headers).get("authorization"),
        body: operation.body,
        query: operation.query,
      });

      if (operation.method === "DELETE") {
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            id: "card_1",
            appUrl: "https://app.teakvault.com/?card=card_1",
            cardId: "card_1",
            content: "Design note",
            deletedIds: ["card_2"],
            fileKey: "users/user_1/file/image.png",
            items: [{ id: "card_1", metadataTitle: "Design note" }],
            metadataTitle: "Design note",
            pageInfo: { hasMore: false, nextCursor: null },
            status: "created",
            total: 1,
            uploadUrl: "https://upload.example",
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }
        )
      );
    });
    const toolCalls = [
      ["teak_v1_list_cards", { limit: 25, cursor: "cursor_1", tag: "design" }],
      ["teak_v1_create_card", { content: "https://example.com" }],
      [
        "teak_v1_create_card",
        {
          fileEtag: '"upload-etag"',
          fileKey: "users/user_1/file/readme.md",
          fileName: "readme.md",
          fileSize: 42,
          mimeType: "text/markdown",
        },
      ],
      [
        "teak_v1_create_card",
        {
          cardType: "image",
          fileKey: "users/user_1/file/image.png",
          fileName: "image.png",
          fileSize: 123,
          mimeType: "image/png",
        },
      ],
      ["teak_v1_search_cards", { q: "design", limit: 10 }],
      ["teak_v1_delete_card", { cardId: "card_1", confirm: true }],
      ["teak_v1_get_card", { cardId: "card_1" }],
      ["teak_v1_list_tags", {}],
      ["teak_v1_get_card_changes", { since: 1_710_000_000_000, limit: 10 }],
      [
        "teak_v1_bulk_cards",
        {
          operation: "favorite",
          items: [{ cardId: "card_1", isFavorited: true }],
        },
      ],
      [
        "teak_v1_create_upload",
        { fileName: "image.png", mimeType: "image/png", fileSize: 123 },
      ],
      ["search", { query: "design" }],
      ["fetch", { id: "card_1" }],
    ] as const;
    for (const [index, toolCall] of toolCalls.entries()) {
      const result = await callTeakV1Tool(
        toolCall[0],
        toolCall[1],
        mcpRequest({ jsonrpc: "2.0", id: index + 9, method: "tools/call" }),
        executor
      );
      expect(result.isError).toBeUndefined();
    }

    expect(captured.map(({ method, path }) => `${method} ${path}`)).toEqual([
      "GET /v1/cards",
      "POST /v1/cards",
      "POST /v1/cards",
      "POST /v1/cards",
      "GET /v1/cards",
      "DELETE /v1/cards/card_1",
      "GET /v1/cards/card_1",
      "GET /v1/tags",
      "GET /v1/cards/changes",
      "POST /v1/cards/bulk",
      "POST /v1/uploads",
      "GET /v1/cards",
      "GET /v1/cards/card_1",
    ]);
    expect(captured[2]?.body).toEqual({
      fileEtag: '"upload-etag"',
      fileKey: "users/user_1/file/readme.md",
      fileName: "readme.md",
      fileSize: 42,
      mimeType: "text/markdown",
    });
    expect(captured[3]?.body).toMatchObject({ cardType: "image" });
    expect(
      captured.every((call) => call.authorization === TEST_AUTHORIZATION)
    ).toBe(true);
    expect(captured[0]?.query).toEqual({
      cursor: "cursor_1",
      tag: "design",
      limit: 25,
      include: "content,metadata",
    });
    expect(captured[1]?.body).toEqual({ content: "https://example.com" });
    expect(captured[9]?.body).toEqual({
      operation: "favorite",
      items: [{ cardId: "card_1", isFavorited: true }],
    });
    expect(captured[10]?.body).toEqual({
      fileName: "image.png",
      mimeType: "image/png",
      fileSize: 123,
    });
    expect(captured[4]?.query).toEqual({
      q: "design",
      limit: 10,
      include: "content,metadata",
    });
    expect(captured[11]?.query).toEqual({
      q: "design",
      limit: 10,
      include: "content,metadata",
    });
  });

  test("finds similar cards through similarTo", async () => {
    const captured: HttpCall[] = [];
    const executor = httpMock((operation: HttpCall) => {
      captured.push(operation);
      return Promise.resolve(
        Response.json({
          items: [{ id: "card_2" }],
          pageInfo: { hasMore: false, nextCursor: null },
          similarity: "ok",
        })
      );
    }) as PublicApiToolExecutor;
    const result = await callTeakV1Tool(
      "teak_v1_find_similar_cards",
      { cardId: "card_1", type: "image", limit: 5 },
      mcpRequest({ jsonrpc: "2.0", id: 53, method: "tools/call" }),
      executor
    );
    expect(captured[0]).toMatchObject({
      method: "GET",
      path: "/v1/cards",
      query: { similarTo: "card_1", type: "image", limit: 5 },
    });
    expect(result.structuredContent).toMatchObject({
      total: 1,
      similarity: "ok",
    });
  });

  test("get_card_content passes kind, and leaves it out when not given", async () => {
    const captured: HttpCall[] = [];
    const executor = httpMock((operation: HttpCall) => {
      captured.push(operation);
      return Promise.resolve(
        Response.json({
          cardId: "card_1",
          charCount: 10,
          kind: "article",
          text: "## Gardens",
          truncated: false,
        })
      );
    }) as PublicApiToolExecutor;
    const result = await callTeakV1Tool(
      "teak_v1_get_card_content",
      { cardId: "card_1", kind: "article" },
      mcpRequest({ jsonrpc: "2.0", id: 61, method: "tools/call" }),
      executor
    );
    await callTeakV1Tool(
      "teak_v1_get_card_content",
      { cardId: "card_1" },
      mcpRequest({ jsonrpc: "2.0", id: 62, method: "tools/call" }),
      executor
    );
    const refused = await callTeakV1Tool(
      "teak_v1_get_card_content",
      { cardId: "card_1", kind: "slides" },
      mcpRequest({ jsonrpc: "2.0", id: 63, method: "tools/call" }),
      executor
    );

    expect(captured).toHaveLength(2);
    expect(captured[0]).toMatchObject({
      method: "GET",
      path: "/v1/cards/card_1/content",
      query: { kind: "article" },
    });
    expect(captured[1]).toMatchObject({
      method: "GET",
      path: "/v1/cards/card_1/content",
    });
    expect(captured[1]).not.toHaveProperty("query");
    expect(result.content[0]).toMatchObject({
      text: "Read 10 characters of article from card card_1",
    });
    expect(refused.isError).toBe(true);
  });

  test("pin tools reach the pin routes with their bodies", async () => {
    const captured: HttpCall[] = [];
    const executor = httpMock((operation: HttpCall) => {
      captured.push(operation);
      return Promise.resolve(
        Response.json(
          operation.method === "PATCH"
            ? { id: "card_1", isPinned: true }
            : {
                items: [{ id: "card_2" }, { id: "card_1" }],
                pageInfo: { hasMore: false, nextCursor: null },
              }
        )
      );
    }) as PublicApiToolExecutor;
    const call = (name: string, input: unknown) =>
      callTeakV1Tool(
        name,
        input,
        mcpRequest({ jsonrpc: "2.0", id: 71, method: "tools/call" }),
        executor
      );

    const pinned = await call("teak_v1_set_card_pinned", {
      cardId: "card_1",
      isPinned: true,
    });
    const listed = await call("teak_v1_list_pinned_cards", {});
    const reordered = await call("teak_v1_reorder_pinned_cards", {
      cardIds: ["card_2", "card_1"],
    });
    const refused = await call("teak_v1_reorder_pinned_cards", {
      cardIds: Array.from({ length: 13 }, (_, index) => `card_${index}`),
    });

    expect(captured[0]).toMatchObject({
      method: "PATCH",
      path: "/v1/cards/card_1/pin",
      body: { isPinned: true },
    });
    expect(pinned.content[0]?.text).toBe("Card pinned");
    expect(captured[1]).toMatchObject({
      method: "GET",
      path: "/v1/cards",
      query: { pinned: true },
    });
    expect(listed.structuredContent).toMatchObject({ total: 2 });
    expect(captured[2]).toMatchObject({
      method: "PUT",
      path: "/v1/cards/pinned/order",
      body: { cardIds: ["card_2", "card_1"] },
    });
    expect(reordered.structuredContent).toMatchObject({
      items: [{ id: "card_2" }, { id: "card_1" }],
    });
    expect(refused.isError).toBe(true);
    expect(captured).toHaveLength(3);
  });

  test("highlight tools reach the highlight routes with their bodies", async () => {
    const captured: HttpCall[] = [];
    const executor = httpMock((operation: HttpCall) => {
      captured.push(operation);
      return Promise.resolve(
        operation.method === "DELETE"
          ? new Response(null, { status: 204 })
          : Response.json(
              operation.method === "GET"
                ? { items: [{ id: "h_1" }, { id: "h_2" }] }
                : { id: "h_1", note: null }
            )
      );
    }) as PublicApiToolExecutor;
    const call = (name: string, input: unknown) =>
      callTeakV1Tool(
        name,
        input,
        mcpRequest({ jsonrpc: "2.0", id: 70, method: "tools/call" }),
        executor
      );
    const listed = await call("teak_v1_list_highlights", { cardId: "card_1" });
    await call("teak_v1_create_highlight", {
      cardId: "card_1",
      quote: "Plant marigolds",
      note: "Spring",
      suffix: " around",
    });
    const cleared = await call("teak_v1_update_highlight", {
      highlightId: "h_1",
      note: null,
    });
    const refused = await call("teak_v1_delete_highlight", {
      highlightId: "h_1",
    });
    await call("teak_v1_delete_highlight", {
      highlightId: "h_1",
      confirm: true,
    });

    expect(
      captured.map(({ headers: _headers, ...operation }) => operation)
    ).toEqual([
      { method: "GET", path: "/v1/cards/card_1/highlights" },
      {
        method: "POST",
        path: "/v1/cards/card_1/highlights",
        body: { quote: "Plant marigolds", note: "Spring", suffix: " around" },
      },
      { method: "PATCH", path: "/v1/highlights/h_1", body: { note: null } },
      { method: "DELETE", path: "/v1/highlights/h_1" },
    ]);
    expect(listed.content[0]).toMatchObject({ text: "Fetched 2 highlights" });
    expect(cleared.content[0]).toMatchObject({
      text: "Cleared the note of h_1",
    });
    expect(refused.isError).toBe(true);
  });

  test("get_card_links reads the card and returns only its links and backlinks", async () => {
    const captured: HttpCall[] = [];
    const links = [{ id: "card_2", missing: false, title: "B", type: "text" }];
    const executor = httpMock((operation: HttpCall) => {
      captured.push(operation);
      return Promise.resolve(
        Response.json({
          backlinks: [],
          backlinksTruncated: false,
          content: "See [[B|teak:card_2]]",
          id: "card_1",
          links,
          linksTruncated: false,
        })
      );
    }) as PublicApiToolExecutor;
    const result = await callTeakV1Tool(
      "teak_v1_get_card_links",
      { cardId: "card_1" },
      mcpRequest({ jsonrpc: "2.0", id: 60, method: "tools/call" }),
      executor
    );
    expect(captured[0]).toMatchObject({
      method: "GET",
      path: "/v1/cards/card_1",
    });
    expect(result.structuredContent).toEqual({
      backlinks: [],
      backlinksTruncated: false,
      links,
      linksTruncated: false,
    });
    expect(result.content[0]).toMatchObject({
      text: "Card card_1 links to 1 card; 0 cards link to it",
    });
  });

  test("get_card_links says one card links to it and keeps the truncation flags", async () => {
    const executor = mock(() =>
      Promise.resolve(
        Response.json({
          backlinks: [
            { id: "card_2", missing: false, title: "B", type: "text" },
          ],
          backlinksTruncated: true,
          links: [],
          linksTruncated: true,
        })
      )
    ) as PublicApiToolExecutor;
    const result = await callTeakV1Tool(
      "teak_v1_get_card_links",
      { cardId: "card_1" },
      mcpRequest({ jsonrpc: "2.0", id: 61, method: "tools/call" }),
      executor
    );
    expect(result.content[0]).toMatchObject({
      text: "Card card_1 links to 0 cards (truncated); 1 card (truncated) links to it",
    });
    expect(result.structuredContent).toMatchObject({
      backlinksTruncated: true,
      linksTruncated: true,
    });
  });

  test("search passes a reserved tag on and keeps isHidden on each card", async () => {
    const captured: HttpCall[] = [];
    const executor = httpMock((operation: HttpCall) => {
      captured.push(operation);
      return Promise.resolve(
        Response.json({
          items: [{ id: "card_1", isHidden: true }],
          pageInfo: { hasMore: false, nextCursor: null },
        })
      );
    }) as PublicApiToolExecutor;
    const result = await callTeakV1Tool(
      "teak_v1_search_cards",
      { q: "#secret" },
      mcpRequest({ jsonrpc: "2.0", id: 54, method: "tools/call" }),
      executor
    );
    expect(captured[0]?.query).toMatchObject({ q: "#secret" });
    expect(result.structuredContent).toMatchObject({
      items: [{ id: "card_1", isHidden: true }],
      total: 1,
    });
  });

  test("gives the model the cards as JSON and always fetches content", async () => {
    const captured: HttpCall[] = [];
    const executor = httpMock((operation: HttpCall) => {
      captured.push(operation);
      return Promise.resolve(
        Response.json({
          items: [{ id: "card_1", type: "text", content: "Less, but better." }],
          pageInfo: { hasMore: false, nextCursor: null },
        })
      );
    }) as PublicApiToolExecutor;
    const result = await callTeakV1Tool(
      "teak_v1_search_cards",
      { q: "design", include: ["metadata"] },
      mcpRequest({ jsonrpc: "2.0", id: 55, method: "tools/call" }),
      executor
    );
    expect(captured[0]?.query).toMatchObject({ include: "content,metadata" });
    expect(result.content[0]?.text).toBe("Fetched 1 card");
    expect(JSON.parse(result.content[1]?.text ?? "")).toEqual(
      result.structuredContent
    );
  });

  test("count summaries say 1 card, 1 tag and 2 cards, not 1 cards", async () => {
    const reply = (items: unknown[], extra: Record<string, unknown> = {}) =>
      respondWith(() =>
        Promise.resolve(
          Response.json({
            items,
            pageInfo: { hasMore: false, nextCursor: null },
            ...extra,
          })
        )
      );
    const summary = async (
      name: string,
      args: Record<string, unknown>,
      executor: PublicApiToolExecutor
    ) =>
      (
        await callTeakV1Tool(
          name,
          args,
          mcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/call" }),
          executor
        )
      ).content[0]?.text;
    const one = [{ id: "card_1", type: "text", content: "Less, but better." }];
    const two = [...one, { id: "card_2", type: "text", content: "More." }];

    expect(await summary("teak_v1_list_cards", {}, reply(one))).toBe(
      "Fetched 1 card"
    );
    expect(await summary("teak_v1_list_cards", {}, reply(two))).toBe(
      "Fetched 2 cards"
    );
    expect(await summary("teak_v1_search_cards", { q: "x" }, reply(one))).toBe(
      "Fetched 1 card"
    );
    expect(await summary("teak_v1_list_favorite_cards", {}, reply(one))).toBe(
      "Fetched 1 favorite card"
    );
    expect(await summary("teak_v1_list_pinned_cards", {}, reply(two))).toBe(
      "Fetched 2 pinned cards"
    );
    expect(
      await summary(
        "teak_v1_find_similar_cards",
        { cardId: "card_9" },
        reply(one)
      )
    ).toBe("Found 1 similar card");
    expect(await summary("search", { query: "x" }, reply(one))).toBe(
      "Found 1 card"
    );
    expect(
      await summary("teak_v1_list_tags", {}, reply([{ name: "ux", count: 3 }]))
    ).toBe("Fetched 1 tag");
    expect(
      await summary(
        "teak_v1_get_card_changes",
        { since: 0 },
        reply(one, { deletedIds: ["card_2"] })
      )
    ).toBe("Fetched 1 changed card and 1 deleted ID");
    expect(
      await summary(
        "teak_v1_get_me",
        {},
        respondWith(() =>
          Promise.resolve(
            Response.json({ data: { plan: "free", cardCount: 1 } })
          )
        )
      )
    ).toBe("Signed in on the Free plan with 1 card");
    expect(
      await summary(
        "teak_v1_reorder_pinned_cards",
        { cardIds: ["card_1"] },
        respondWith(() => Promise.resolve(Response.json({ items: one })))
      )
    ).toBe("Reordered 1 pinned card");
    expect(
      await summary(
        "teak_v1_get_card_content",
        { cardId: "card_1" },
        respondWith(() =>
          Promise.resolve(Response.json({ charCount: 1, kind: "text" }))
        )
      )
    ).toBe("Read 1 character of text from card card_1");
  });

  test("passes text: through to search image text", async () => {
    const captured: HttpCall[] = [];
    const executor = httpMock((operation: HttpCall) => {
      captured.push(operation);
      return Promise.resolve(
        Response.json({
          items: [{ id: "card_1" }],
          pageInfo: { hasMore: false, nextCursor: null },
        })
      );
    }) as PublicApiToolExecutor;
    const result = await callTeakV1Tool(
      "teak_v1_search_cards",
      { q: "text:4411" },
      mcpRequest({ jsonrpc: "2.0", id: 55, method: "tools/call" }),
      executor
    );
    expect(captured[0]?.query).toMatchObject({ q: "text:4411" });
    expect(result.structuredContent).toMatchObject({
      items: [{ id: "card_1" }],
    });
    const tool = TEAK_V1_TOOLS.find(
      (candidate) => candidate.name === "teak_v1_search_cards"
    );
    expect(tool?.description).toContain('text:"total due"');
  });

  test("passes the search mode through and reports the one that ran", async () => {
    const captured: HttpCall[] = [];
    const executor = httpMock((operation: HttpCall) => {
      captured.push(operation);
      return Promise.resolve(
        Response.json({
          items: [{ id: "card_1" }],
          pageInfo: { hasMore: false, nextCursor: null },
          searchMode: "keyword",
        })
      );
    }) as PublicApiToolExecutor;
    const search = await callTeakV1Tool(
      "teak_v1_search_cards",
      { q: "cozy reading nook", mode: "semantic" },
      mcpRequest({ jsonrpc: "2.0", id: 51, method: "tools/call" }),
      executor
    );
    expect(captured[0]?.query).toMatchObject({
      q: "cozy reading nook",
      mode: "semantic",
    });
    expect(search.structuredContent).toMatchObject({ searchMode: "keyword" });
    await expect(
      callTeakV1Tool(
        "teak_v1_list_cards",
        { q: "chair", mode: "bogus" },
        mcpRequest({ jsonrpc: "2.0", id: 52, method: "tools/call" }),
        executor
      )
    ).resolves.toMatchObject({ isError: true });
    expect(captured).toHaveLength(1);
  });

  test("forwards search filters, new tools, and idempotency keys to the API", async () => {
    const captured: HttpCall[] = [];
    const executor = respondWith((operation: HttpCall) => {
      captured.push(operation);
      if (operation.method === "POST" && operation.path.endsWith("/restore")) {
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      if (operation.path.endsWith("/save-pdf")) {
        const created = !captured
          .slice(0, -1)
          .some((earlier) => earlier.path.endsWith("/save-pdf"));
        return Promise.resolve(
          Response.json(
            { cardId: "doc_1", created },
            {
              status: created ? 201 : 200,
            }
          )
        );
      }
      return Promise.resolve(
        Response.json({
          cardId: null,
          items: [{ id: "card_1" }],
          pageInfo: { hasMore: true, nextCursor: "next" },
          data: {
            id: "u",
            email: "e",
            plan: "free",
            cardCount: 3,
            cardLimit: 200,
            locale: "de",
          },
        })
      );
    });
    const call = (name: string, input: unknown) =>
      callTeakV1Tool(
        name,
        input,
        mcpRequest({ jsonrpc: "2.0", id: 50, method: "tools/call" }),
        executor
      );

    const search = await call("teak_v1_search_cards", {
      q: "poster",
      type: ["image", "link"],
      hue: ["blue"],
      trashed: true,
      include: ["content", "processing"],
    });
    expect(captured[0]?.query).toEqual({
      q: "poster",
      type: ["image", "link"],
      hue: ["blue"],
      trashed: true,
      include: "content,processing",
    });
    expect(search.structuredContent).toMatchObject({
      total: 1,
      pageInfo: { hasMore: true, nextCursor: "next" },
    });

    const restored = await call("teak_v1_restore_card", { cardId: "card_1" });
    expect(`${captured[1]?.method} ${captured[1]?.path}`).toBe(
      "POST /v1/cards/card_1/restore"
    );
    expect(restored.structuredContent).toEqual({
      status: "restored",
      cardId: "card_1",
    });

    await call("teak_v1_check_duplicate_url", { url: "https://example.com" });
    expect(captured[2]).toMatchObject({
      path: "/v1/cards/duplicate",
      query: { url: "https://example.com" },
    });

    const me = await call("teak_v1_get_me", {});
    expect(me.structuredContent).toMatchObject({
      plan: "free",
      cardCount: 3,
      locale: "de",
    });

    await call("teak_v1_update_card", {
      cardId: "card_1",
      removeAiTags: ["x"],
    });
    expect(captured[4]?.body).toEqual({ removeAiTags: ["x"] });

    await call("teak_v1_create_card", {
      content: "a",
      idempotencyKey: "step-1",
    });
    expect(captured[5]?.body).toEqual({ content: "a" });
    expect(new Headers(captured[5]?.headers).get("Idempotency-Key")).toBe(
      "step-1"
    );

    await call("teak_v1_set_card_archived", {
      cardId: "card_1",
      isArchived: true,
    });
    expect(captured[6]).toMatchObject({
      method: "PATCH",
      path: "/v1/cards/card_1",
      body: { isArchived: true },
    });

    await call("teak_v1_list_cards", { archived: "only" });
    expect(captured[7]?.query).toMatchObject({ archived: "only" });

    await call("teak_v1_set_card_done", { cardId: "card_1", done: true });
    await call("teak_v1_set_card_done", { cardId: "card_1", done: false });
    expect(captured.slice(8, 10)).toMatchObject([
      { method: "POST", path: "/v1/cards/card_1/done" },
      { method: "DELETE", path: "/v1/cards/card_1/done" },
    ]);

    const saved = await call("teak_v1_save_card_pdf", { cardId: "card_1" });
    expect(captured[10]).toMatchObject({
      method: "POST",
      path: "/v1/cards/card_1/save-pdf",
    });
    expect(saved.content[0]?.text).toBe("Saved the PDF as card doc_1");
    expect(saved.structuredContent).toEqual({
      cardId: "doc_1",
      created: true,
    });
    const again = await call("teak_v1_save_card_pdf", { cardId: "card_1" });
    expect(again.content[0]?.text).toBe("The PDF is already card doc_1");
    expect(again.structuredContent).toEqual({
      cardId: "doc_1",
      created: false,
    });
  });

  test("tag tools start tag changes and poll their progress", async () => {
    const captured: HttpCall[] = [];
    const executor = respondWith((operation: HttpCall) => {
      captured.push(operation);
      return Promise.resolve(
        Response.json(
          {
            operationId: "op_1",
            id: "op_1",
            kind: "rename",
            status: operation.method === "GET" ? "completed" : "running",
            changed: 1,
            total: 1,
          },
          { status: operation.method === "GET" ? 200 : 202 }
        )
      );
    });
    const call = (name: string, input: unknown) =>
      callTeakV1Tool(
        name,
        input,
        mcpRequest({ jsonrpc: "2.0", id: 52, method: "tools/call" }),
        executor
      );

    const renamed = await call("teak_v1_rename_tag", {
      from: "Design",
      to: "design-systems",
    });
    expect(captured[0]).toMatchObject({
      method: "POST",
      path: "/v1/tags/rename",
      body: { from: "Design", to: "design-systems" },
    });
    expect(renamed.structuredContent).toMatchObject({ operationId: "op_1" });

    await call("teak_v1_merge_tags", { from: "ux", into: "research" });
    expect(captured[1]).toMatchObject({
      method: "POST",
      path: "/v1/tags/merge",
      body: { from: "ux", into: "research" },
    });

    const unconfirmed = await call("teak_v1_delete_tag", { tag: "old" });
    expect(unconfirmed.isError).toBe(true);
    await call("teak_v1_delete_tag", { tag: "old", confirm: true });
    expect(captured[2]).toMatchObject({
      method: "POST",
      path: "/v1/tags/delete",
      body: { tag: "old" },
    });

    const polled = await call("teak_v1_get_tag_operation", {
      operationId: "op_1",
    });
    expect(captured[3]).toMatchObject({
      method: "GET",
      path: "/v1/tags/operations/op_1",
    });
    expect(polled.content[0]?.text).toBe(
      "Tag rename completed: 1 card changed of 1"
    );
    expect(captured).toHaveLength(4);

    const legacy = "x".repeat(70);
    await call("teak_v1_delete_tag", { tag: legacy, confirm: true });
    expect(captured[4]).toMatchObject({
      path: "/v1/tags/delete",
      body: { tag: legacy },
    });
    const tooLongTarget = await call("teak_v1_rename_tag", {
      from: legacy,
      to: legacy,
    });
    expect(tooLongTarget.isError).toBe(true);
    expect(captured).toHaveLength(5);
  });

  test("folder rule tools send rules and follow and undo rule runs", async () => {
    const captured: HttpCall[] = [];
    const executor = respondWith((operation: HttpCall) => {
      captured.push(operation);
      return Promise.resolve(
        Response.json({
          id: "run_1",
          name: "Fonts",
          status: operation.method === "POST" ? "undoing" : "done",
          filedCount: 3,
          taggedCount: 1,
        })
      );
    });
    const call = (name: string, input: unknown) =>
      callTeakV1Tool(
        name,
        input,
        mcpRequest({ jsonrpc: "2.0", id: 52, method: "tools/call" }),
        executor
      );

    await call("teak_v1_update_folder", {
      folderId: "folder_1",
      autoTags: ["type"],
      autoFileQuery: "tag:fonts",
      autoFileEnabled: true,
    });
    expect(captured[0]).toMatchObject({
      method: "PATCH",
      path: "/v1/folders/folder_1",
      body: {
        autoTags: ["type"],
        autoFileQuery: "tag:fonts",
        autoFileEnabled: true,
      },
    });
    await call("teak_v1_update_folder", {
      folderId: "folder_1",
      autoFileQuery: null,
    });
    expect(captured[1]).toMatchObject({ body: { autoFileQuery: null } });

    const got = await call("teak_v1_get_folder_rule_run", {
      folderId: "folder_1",
      runId: "run_1",
    });
    expect(captured[2]).toMatchObject({
      method: "GET",
      path: "/v1/folders/folder_1/rule-runs/run_1",
    });
    expect(got.content[0]?.text).toBe(
      "Rule run done: filed 3 cards, tagged 1 card"
    );

    const undone = await call("teak_v1_undo_folder_rule_run", {
      folderId: "folder_1",
      runId: "run_1",
    });
    expect(captured[3]).toMatchObject({
      method: "POST",
      path: "/v1/folders/folder_1/rule-runs/run_1/undo",
    });
    expect(undone.content[0]?.text).toBe("Undoing rule run run_1");

    const tooManyTags = await call("teak_v1_update_folder", {
      folderId: "folder_1",
      autoTags: Array.from({ length: 11 }, (_, index) => `t${index}`),
    });
    expect(tooManyTags.isError).toBe(true);
    expect(captured).toHaveLength(4);
  });

  test("folder tools map onto the folder endpoints", async () => {
    const captured: HttpCall[] = [];
    const executor = respondWith((operation: HttpCall) => {
      captured.push(operation);
      if (operation.method === "DELETE" && !operation.path.endsWith("/cards")) {
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      return Promise.resolve(
        Response.json({
          id: "folder_1",
          name: "Reading",
          items: [{ id: "folder_1" }],
          updatedIds: ["card_1"],
          failedIds:
            operation.path.endsWith("/cards") && operation.method === "DELETE"
              ? ["card_2"]
              : [],
          folderLimitIds: [],
        })
      );
    });
    const call = (name: string, input: unknown) =>
      callTeakV1Tool(
        name,
        input,
        mcpRequest({ jsonrpc: "2.0", id: 51, method: "tools/call" }),
        executor
      );

    const listed = await call("teak_v1_list_folders", {});
    expect(captured[0]).toMatchObject({ method: "GET", path: "/v1/folders" });
    expect(listed.content[0]?.text).toBe("Fetched 1 folder");

    const got = await call("teak_v1_get_folder", { folderId: "folder_1" });
    expect(captured.pop()).toMatchObject({
      method: "GET",
      path: "/v1/folders/folder_1",
    });
    expect(got.content[0]?.text).toBe("Fetched folder Reading");

    await call("teak_v1_create_folder", { name: "Reading", color: "blue" });
    expect(captured[1]).toMatchObject({
      method: "POST",
      path: "/v1/folders",
      body: { name: "Reading", color: "blue" },
    });

    await call("teak_v1_update_folder", { folderId: "folder_1", color: null });
    expect(captured[2]).toMatchObject({
      method: "PATCH",
      path: "/v1/folders/folder_1",
      body: { color: null },
    });
    const noChange = await call("teak_v1_update_folder", {
      folderId: "folder_1",
    });
    expect(noChange.isError).toBe(true);
    expect(captured).toHaveLength(3);

    const unconfirmed = await call("teak_v1_delete_folder", {
      folderId: "folder_1",
    });
    expect(unconfirmed.isError).toBe(true);
    const deleted = await call("teak_v1_delete_folder", {
      folderId: "folder_1",
      confirm: true,
    });
    expect(captured[3]).toMatchObject({
      method: "DELETE",
      path: "/v1/folders/folder_1",
    });
    expect(deleted.structuredContent).toEqual({
      status: "deleted",
      folderId: "folder_1",
    });

    const added = await call("teak_v1_add_cards_to_folder", {
      folderId: "folder_1",
      cardIds: ["card_1"],
    });
    expect(captured[4]).toMatchObject({
      method: "POST",
      path: "/v1/folders/folder_1/cards",
      body: { cardIds: ["card_1"] },
    });
    expect(added.isError).toBeFalsy();

    const removed = await call("teak_v1_remove_cards_from_folder", {
      folderId: "folder_1",
      cardIds: ["card_1", "card_2"],
    });
    expect(captured[5]).toMatchObject({
      method: "DELETE",
      path: "/v1/folders/folder_1/cards",
    });
    expect(removed.isError).toBe(true);
    expect(removed.content[0]?.text).toBe("Removed 1 card; 1 failed");

    await call("teak_v1_list_cards", { folder: "folder_1" });
    expect(captured[6]?.query).toMatchObject({ folder: "folder_1" });
  });

  test("favorite search tools use the canonical list transport", async () => {
    const captured: Array<{
      path: string;
      query?: Record<string, unknown>;
    }> = [];
    const executor = respondWith((operation: HttpCall) => {
      captured.push({ path: operation.path, query: operation.query });
      return Promise.resolve(
        new Response(
          JSON.stringify({
            items: [{ id: "card_1" }],
            pageInfo: { hasMore: false, nextCursor: null },
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }
        )
      );
    });

    const result = await callTeakV1Tool(
      "teak_v1_list_favorite_cards",
      { limit: 5 },
      mcpRequest({ jsonrpc: "2.0", id: 40, method: "tools/call" }),
      executor
    );

    expect(result.isError).toBeUndefined();
    expect(captured[0]).toEqual({
      path: "/v1/cards",
      query: { limit: 5, include: "content,metadata", favorited: true },
    });
    expect(result.structuredContent).toMatchObject({
      items: [{ id: "card_1" }],
      total: 1,
    });
  });

  test("requires confirm=true for bulk delete tool", async () => {
    const result = await callTeakV1Tool(
      "teak_v1_bulk_cards",
      { operation: "delete", items: [{ cardId: "card_1" }] },
      mcpRequest({ jsonrpc: "2.0", id: 30, method: "tools/call" }),
      mock(
        async () => new Response(JSON.stringify({}), { status: 200 })
      ) as PublicApiToolExecutor
    );

    expect(result.isError).toBe(true);
    expect(result.content[0]?.text.toLowerCase()).toContain("confirm");
  });

  test("forwards raw Markdown through create and update tools", async () => {
    const captured: Array<{ body?: unknown; method: string; path: string }> =
      [];
    const executor = respondWith((operation: HttpCall) => {
      captured.push(operation);
      return Response.json({
        appUrl: "https://app.teakvault.com/?card=card_1",
        cardId: "card_1",
        content: (operation.body as { content?: string } | undefined)?.content,
        id: "card_1",
        status: "created",
        type: "text",
      });
    });
    const created = "\uFEFF  # MCP\r\n\r\n- [ ] create  \n";
    const updated = "  ---\r\ntitle: Update\r\n---  ";

    await callTeakV1Tool(
      "teak_v1_create_card",
      { cardType: "text", content: created },
      mcpRequest({ jsonrpc: "2.0", id: 40, method: "tools/call" }),
      executor
    );
    await callTeakV1Tool(
      "teak_v1_update_card",
      { cardId: "card_1", content: updated },
      mcpRequest({ jsonrpc: "2.0", id: 41, method: "tools/call" }),
      executor
    );

    expect(captured[0]).toMatchObject({
      body: { cardType: "text", content: created },
      method: "POST",
      path: "/v1/cards",
    });
    expect(captured[1]).toMatchObject({
      body: { content: updated },
      method: "PATCH",
      path: "/v1/cards/card_1",
    });
  });

  test("create_card sends the page a text card came from", async () => {
    const captured: Array<{ body?: unknown }> = [];
    const executor = respondWith((operation: HttpCall) => {
      captured.push(operation);
      return Response.json({ cardId: "card_1", status: "created" });
    });
    const tool = TEAK_V1_TOOLS.find(
      (entry) => entry.name === "teak_v1_create_card"
    );
    expect(Object.keys(tool?.inputSchema.properties ?? {})).toEqual(
      expect.arrayContaining(["sourceTitle", "sourceUrl"])
    );

    const result = await callTeakV1Tool(
      "teak_v1_create_card",
      {
        cardType: "text",
        content: "A quote",
        sourceTitle: "An essay",
        sourceUrl: "https://example.com/essay",
      },
      mcpRequest({ jsonrpc: "2.0", id: 42, method: "tools/call" }),
      executor
    );

    expect(result.isError).toBeUndefined();
    expect(captured[0]?.body).toEqual({
      cardType: "text",
      content: "A quote",
      sourceTitle: "An essay",
      sourceUrl: "https://example.com/essay",
    });
  });

  test("update_card sends palette color edits", async () => {
    const captured: Array<{ body?: unknown }> = [];
    const executor = respondWith((operation: HttpCall) => {
      captured.push(operation);
      return Response.json({ id: "card_1" });
    });
    const tool = TEAK_V1_TOOLS.find(
      (entry) => entry.name === "teak_v1_update_card"
    );
    expect(Object.keys(tool?.inputSchema.properties ?? {})).toEqual(
      expect.arrayContaining(["addColors", "removeColors"])
    );

    const result = await callTeakV1Tool(
      "teak_v1_update_card",
      { cardId: "card_1", addColors: ["#4ECDC4"], removeColors: ["#FF6B6B"] },
      mcpRequest({ jsonrpc: "2.0", id: 43, method: "tools/call" }),
      executor
    );

    expect(result.isError).toBeUndefined();
    expect(captured[0]?.body).toEqual({
      addColors: ["#4ECDC4"],
      removeColors: ["#FF6B6B"],
    });

    const empty = await callTeakV1Tool(
      "teak_v1_update_card",
      { cardId: "card_1", addColors: [] },
      mcpRequest({ jsonrpc: "2.0", id: 44, method: "tools/call" }),
      executor
    );
    expect(empty.isError).toBe(true);
    expect(captured).toHaveLength(1);
  });

  test("returns a validation error for incomplete file-card input", async () => {
    const executor = mock(async () =>
      Response.json({ status: "created", cardId: "unexpected" })
    ) as PublicApiToolExecutor;
    const result = await callTeakV1Tool(
      "teak_v1_create_card",
      {
        fileKey: "users/user_1/file/readme.md",
        fileName: "readme.md",
      },
      mcpRequest({ jsonrpc: "2.0", id: 29, method: "tools/call" }),
      executor
    );

    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("mimeType");
    expect(executor).not.toHaveBeenCalled();
  });

  test("refuses an argument the tool doesn't take, naming the ones it does", async () => {
    const executor = mock(async () =>
      Response.json({ items: [], pageInfo: { hasMore: false } })
    ) as PublicApiToolExecutor;
    const result = await callTeakV1Tool(
      "teak_v1_search_cards",
      { query: "design" },
      mcpRequest({ jsonrpc: "2.0", id: 60, method: "tools/call" }),
      executor
    );

    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("Unknown argument `query`");
    expect(result.content[0]?.text).toContain("`q`");
    expect(executor).not.toHaveBeenCalled();
  });

  test.each([
    ["teak_v1_create_card", { content: "a note", tag: ["x"] }, "tag"],
    [
      "teak_v1_update_card",
      { cardId: "card_1", notes: "n", title: "t" },
      "title",
    ],
    [
      "teak_v1_bulk_cards",
      { operation: "favorite", items: [{}], force: true },
      "force",
    ],
    ["teak_v1_create_folder", { name: "Reading", colour: "red" }, "colour"],
    [
      "teak_v1_update_folder",
      { folderId: "f1", name: "R", colour: "red" },
      "colour",
    ],
  ])(
    "%s refuses an argument it doesn't take, so a write doesn't lose it",
    async (tool, args, key) => {
      const executor = mock(async () =>
        Response.json({})
      ) as PublicApiToolExecutor;
      const result = await callTeakV1Tool(
        tool,
        args,
        mcpRequest({ jsonrpc: "2.0", id: 63, method: "tools/call" }),
        executor
      );

      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain(`Unknown argument \`${key}\``);
      expect(executor).not.toHaveBeenCalled();
    }
  );

  test("names the argument a validation error is about", async () => {
    const result = await callTeakV1Tool(
      "teak_v1_get_card",
      {},
      mcpRequest({ jsonrpc: "2.0", id: 61, method: "tools/call" }),
      mock(async () => Response.json({})) as PublicApiToolExecutor
    );

    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toBe("INVALID_INPUT: `cardId` is required");
  });

  test.each([
    [
      "teak_v1_set_card_archived",
      { cardId: "card_1" },
      "`isArchived` is required",
    ],
    [
      "teak_v1_set_card_archived",
      { cardId: "card_1", isArchived: "yes" },
      "`isArchived` must be true or false",
    ],
    [
      "teak_v1_set_card_favorite",
      { cardId: "card_1" },
      "`isFavorited` is required",
    ],
    [
      "teak_v1_set_card_favorite",
      { cardId: "card_1", isFavorited: 1 },
      "`isFavorited` must be true or false",
    ],
    ["teak_v1_get_card", { cardId: 7 }, "`cardId` must be a string"],
    ["teak_v1_search_cards", { limit: "ten" }, "`limit` must be a number"],
    ["teak_v1_search_cards", { limit: 500 }, "`limit` must be 100 or less"],
    ["teak_v1_search_cards", { limit: 0 }, "`limit` must be 1 or more"],
    ["teak_v1_create_folder", { name: "  " }, "`name`: Name the folder"],
    [
      "teak_v1_update_folder",
      { folderId: "folder_1", name: "" },
      "`name`: Name the folder",
    ],
    [
      "teak_v1_create_folder",
      { name: "a".repeat(301) },
      "`name`: Folder names can be at most 300 characters",
    ],
    ["teak_v1_rename_tag", { from: "a", to: "" }, "`to`: Name the tag"],
    [
      "teak_v1_create_folder",
      { name: "Reading", kind: "smart" },
      "A smart folder needs a `query`",
    ],
  ])(
    "%s %j says what is wrong in plain words: %s",
    async (tool, args, message) => {
      const executor = mock(async () =>
        Response.json({})
      ) as PublicApiToolExecutor;
      const result = await callTeakV1Tool(
        tool,
        args,
        mcpRequest({ jsonrpc: "2.0", id: 63, method: "tools/call" }),
        executor
      );

      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toBe(`INVALID_INPUT: ${message}`);
      expect(executor).not.toHaveBeenCalled();
    }
  );

  test.each([
    ["teak_v1_get_card", { cardId: ".." }],
    ["teak_v1_add_cards_to_folder", { folderId: "..", cardIds: ["card_1"] }],
    ["teak_v1_delete_highlight", { highlightId: ".", confirm: true }],
  ])("%s refuses an id that isn't one: %j", async (tool, args) => {
    const executor = mock(async () =>
      Response.json({})
    ) as PublicApiToolExecutor;
    const result = await callTeakV1Tool(
      tool,
      args,
      mcpRequest({ jsonrpc: "2.0", id: 62, method: "tools/call" }),
      executor
    );

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({ code: "INVALID_INPUT" });
    expect(executor).not.toHaveBeenCalled();
  });

  test("requires confirm=true for delete tool", async () => {
    const result = await callTeakV1Tool(
      "teak_v1_delete_card",
      { cardId: "card_1" },
      mcpRequest({ jsonrpc: "2.0", id: 3, method: "tools/call" }),
      mock(
        async () => new Response(null, { status: 204 })
      ) as PublicApiToolExecutor
    );

    expect(result.isError).toBe(true);
    expect(result.content[0]?.text.toLowerCase()).toContain("expected true");
  });

  test("maps v1 errors to MCP isError payloads", async () => {
    const result = await callTeakV1Tool(
      "teak_v1_create_card",
      { content: "hello" },
      mcpRequest({ jsonrpc: "2.0", id: 4, method: "tools/call" }),
      mock(
        async () =>
          new Response(
            JSON.stringify({
              code: "RATE_LIMITED",
              error: "Too many requests",
            }),
            {
              status: 429,
              headers: { "Content-Type": "application/json" },
            }
          )
      ) as PublicApiToolExecutor
    );

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toEqual({
      status: 429,
      code: "RATE_LIMITED",
      error: "Too many requests",
    });
  });

  test.each([
    ["teak_v1_search_cards", -5],
    ["teak_v1_search_cards", 0],
    ["teak_v1_search_cards", 101],
    ["teak_v1_list_favorite_cards", -5],
    ["teak_v1_list_cards", 101],
  ])(
    "%s rejects limit %p before calling the API",
    async (tool: string, limit: number) => {
      const executor = mock(async () =>
        Response.json({ items: [], pageInfo: { hasMore: false } })
      ) as PublicApiToolExecutor;
      const result = await callTeakV1Tool(
        tool,
        { q: "design", limit },
        mcpRequest({ jsonrpc: "2.0", id: 51, method: "tools/call" }),
        executor
      );

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ code: "INVALID_INPUT" });
      expect(executor).not.toHaveBeenCalled();
    }
  );

  test("flags a bulk operation with failed items as a tool error", async () => {
    const executor = mock(async () =>
      Response.json({
        operation: "create",
        results: [
          { index: 0, status: "success", cardId: "card_1" },
          {
            index: 1,
            status: "error",
            code: "INVALID_INPUT",
            error: "Each create item must include `content` or `url`",
          },
        ],
        summary: { total: 2, succeeded: 1, failed: 1 },
      })
    ) as PublicApiToolExecutor;
    const result = await callTeakV1Tool(
      "teak_v1_bulk_cards",
      { operation: "create", items: [{ content: "a" }, {}] },
      mcpRequest({ jsonrpc: "2.0", id: 52, method: "tools/call" }),
      executor
    );

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      summary: { total: 2, succeeded: 1, failed: 1 },
    });
    expect(result.content[0]?.text).toContain("1 of 2 items failed");
    expect(result.content[0]?.text).toContain("INVALID_INPUT");
  });

  test("reports a fully successful bulk operation without an error", async () => {
    const executor = mock(async () =>
      Response.json({
        operation: "favorite",
        results: [{ index: 0, status: "success", cardId: "card_1" }],
        summary: { total: 1, succeeded: 1, failed: 0 },
      })
    ) as PublicApiToolExecutor;
    const result = await callTeakV1Tool(
      "teak_v1_bulk_cards",
      {
        operation: "favorite",
        items: [{ cardId: "card_1", isFavorited: true }],
      },
      mcpRequest({ jsonrpc: "2.0", id: 53, method: "tools/call" }),
      executor
    );

    expect(result.isError).toBeUndefined();
    expect(result.content[0]?.text).toBe(
      "Bulk favorite complete: 1 of 1 succeeded"
    );
  });
});

describe("link image tools", () => {
  const run = async (tool: string, input: unknown) => {
    const captured: HttpCall[] = [];
    const result = await callTeakV1Tool(
      tool,
      input,
      mcpRequest({ jsonrpc: "2.0", id: 70, method: "tools/call" }),
      httpMock((operation: HttpCall) => {
        const { headers: _headers, ...request } = operation;
        captured.push(request);
        return Promise.resolve(Response.json({ id: "card_1" }));
      }) as PublicApiToolExecutor
    );
    return { captured, result };
  };

  test("upload, apply and reset reach the thumbnail routes", async () => {
    const upload = await run("teak_v1_create_thumbnail_upload", {
      cardId: "card_1",
      fileSize: 2048,
      mimeType: "image/webp",
    });
    expect(upload.captured).toEqual([
      {
        body: { fileSize: 2048, mimeType: "image/webp" },
        method: "POST",
        path: "/v1/cards/card_1/thumbnail/upload",
      },
    ]);
    const set = await run("teak_v1_set_card_thumbnail", {
      cardId: "card_1",
      fileKey: "pending/key",
    });
    expect(set.captured).toEqual([
      {
        body: { fileKey: "pending/key" },
        method: "PUT",
        path: "/v1/cards/card_1/thumbnail",
      },
    ]);
    const reset = await run("teak_v1_reset_card_thumbnail", {
      cardId: "card_1",
    });
    expect(reset.captured).toEqual([
      { method: "DELETE", path: "/v1/cards/card_1/thumbnail" },
    ]);
  });

  test.each([
    { mimeType: "image/svg+xml", fileSize: 10 },
    { mimeType: "image/heic", fileSize: 10 },
    { mimeType: "image/png", fileSize: 20 * 1024 * 1024 + 1 },
  ])(
    "refuses %o before calling the API",
    async (input: { fileSize: number; mimeType: string }) => {
      const { captured, result } = await run(
        "teak_v1_create_thumbnail_upload",
        {
          cardId: "card_1",
          ...input,
        }
      );
      expect(result.isError).toBe(true);
      expect(captured).toEqual([]);
    }
  );

  test("create card says when the link was already in Teak and moved to the top", async () => {
    const card = { id: "card_1", savedAt: 1_760_000_000_000 };
    const executor = respondWith(() =>
      Response.json({
        appUrl: "https://app.teakvault.com/?card=card_1",
        card,
        cardId: "card_1",
        resaved: true,
        status: "created",
        wasArchived: true,
      })
    );
    const result = await callTeakV1Tool(
      "teak_v1_create_card",
      { url: "https://example.com/post?utm_source=x" },
      mcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/call" }),
      executor
    );

    expect(result.content[0]?.text).toBe(
      "Already in Teak, moved to the top: card_1 (back from Archive)"
    );
    expect(result.structuredContent).toMatchObject({
      card,
      resaved: true,
      status: "created",
      wasArchived: true,
    });
    const tool = TEAK_V1_TOOLS.find(
      (entry) => entry.name === "teak_v1_create_card"
    );
    expect(tool?.description).toContain("resaved: true");
  });

  test("search and fetch link to the card on the deployment's own web app", async () => {
    const appUrl = "https://teak.example.org/?card=card_1";
    const card = { appUrl, id: "card_1", content: "Self-hosted" };
    const executor = respondWith((operation: HttpCall) =>
      Response.json(
        operation.path === "/v1/cards/card_1" ? card : { items: [card] }
      )
    );
    const request = mcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/call" });

    const search = await callTeakV1Tool(
      "search",
      { query: "self" },
      request,
      executor
    );
    const fetched = await callTeakV1Tool(
      "fetch",
      { id: "card_1" },
      request,
      executor
    );

    expect(search.structuredContent).toMatchObject({
      results: [{ id: "card_1", url: appUrl }],
    });
    expect(fetched.structuredContent).toMatchObject({ url: appUrl });
  });

  test("records an error outcome when a tool call throws", async () => {
    const capture = spyOn(posthog, "captureBackendEvent").mockResolvedValue(
      undefined
    );
    try {
      const failure = new Error("executor exploded");
      await expect(
        callTeakV1Tool(
          "teak_v1_get_card",
          { cardId: "card_1" },
          mcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/call" }),
          mock(() => Promise.reject(failure))
        )
      ).rejects.toBe(failure);
      expect(capture).toHaveBeenCalledWith(
        "mcp_tool_called",
        undefined,
        expect.objectContaining({ outcome: "error", tool: "teak_v1_get_card" })
      );
    } finally {
      capture.mockRestore();
    }
  });
});
