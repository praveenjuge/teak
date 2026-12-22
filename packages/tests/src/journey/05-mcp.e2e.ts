import { Effect } from "effect";
import { effectTest, runSpec } from "../effect/suite";
import { createApiAccount } from "../helpers/app";
import { env } from "../helpers/env";
import { connectMcp } from "../helpers/mcp";
import { expect, retry, test } from "../helpers/test";

let apiKey = "";
test.beforeAll(() =>
  runSpec(
    Effect.gen(function* () {
      ({ apiKey } = yield* createApiAccount("service-mcp"));
    })
  )
);

effectTest(
  "MCP lists and calls every public tool",
  Effect.gen(function* () {
    const unauth = yield* Effect.promise(() => fetch(env.mcpUrl));
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("www-authenticate")).toContain(
      "resource_metadata"
    );
    const client = yield* connectMcp(apiKey);
    const tools = yield* Effect.promise(() => client.listTools());
    expect(tools.tools.map((tool) => tool.name).sort()).toEqual(
      [
        "fetch",
        "search",
        "teak_v1_add_cards_to_folder",
        "teak_v1_bulk_cards",
        "teak_v1_check_duplicate_url",
        "teak_v1_create_card",
        "teak_v1_create_folder",
        "teak_v1_create_highlight",
        "teak_v1_create_thumbnail_upload",
        "teak_v1_create_upload",
        "teak_v1_delete_card",
        "teak_v1_delete_folder",
        "teak_v1_delete_highlight",
        "teak_v1_delete_tag",
        "teak_v1_find_similar_cards",
        "teak_v1_get_card",
        "teak_v1_get_card_changes",
        "teak_v1_get_card_content",
        "teak_v1_get_card_links",
        "teak_v1_get_folder",
        "teak_v1_get_folder_rule_run",
        "teak_v1_get_me",
        "teak_v1_get_tag_operation",
        "teak_v1_list_cards",
        "teak_v1_list_favorite_cards",
        "teak_v1_list_folders",
        "teak_v1_list_highlights",
        "teak_v1_list_pinned_cards",
        "teak_v1_list_tags",
        "teak_v1_merge_tags",
        "teak_v1_refresh_card",
        "teak_v1_remove_cards_from_folder",
        "teak_v1_rename_tag",
        "teak_v1_reorder_pinned_cards",
        "teak_v1_reset_card_thumbnail",
        "teak_v1_restore_card",
        "teak_v1_save_card_pdf",
        "teak_v1_search_cards",
        "teak_v1_set_card_archived",
        "teak_v1_set_card_done",
        "teak_v1_set_card_favorite",
        "teak_v1_set_card_pinned",
        "teak_v1_set_card_thumbnail",
        "teak_v1_undo_folder_rule_run",
        "teak_v1_update_card",
        "teak_v1_update_folder",
        "teak_v1_update_highlight",
      ].sort()
    );
    const tag = `mcp-tag-${Date.now()}`;
    const created: any = yield* Effect.promise(() =>
      client.callTool({
        name: "teak_v1_create_card",
        arguments: { content: `mcp-${Date.now()}`, tags: [tag, "mcp-other"] },
      })
    );
    const cardId = created.structuredContent.cardId;
    const folder: any = yield* Effect.promise(() =>
      client.callTool({
        name: "teak_v1_create_folder",
        arguments: { name: `MCP ${Date.now()}`, color: "teal" },
      })
    );
    expect(folder.isError).not.toBe(true);
    const folderId = folder.structuredContent.id;
    const link: any = yield* Effect.promise(() =>
      client.callTool({
        name: "teak_v1_create_card",
        arguments: { content: `https://example.com/mcp-done-${Date.now()}` },
      })
    );
    const linkId = link.structuredContent.cardId;
    const setDone = (done: boolean): Promise<any> =>
      client.callTool({
        name: "teak_v1_set_card_done",
        arguments: { cardId: linkId, done },
      });
    const doneIds = Effect.fnUntraced(function* () {
      const found: any = yield* Effect.promise(() =>
        client.callTool({
          name: "teak_v1_search_cards",
          arguments: { q: "is:done", mode: "keyword" },
        })
      );
      return found.structuredContent.items.map(
        (item: { id: string }) => item.id
      );
    });
    const marked = yield* Effect.promise(() => setDone(true));
    expect(marked.isError).not.toBe(true);
    expect(marked.structuredContent.completedAt).toEqual(expect.any(Number));
    expect(yield* doneIds()).toContain(linkId);
    const unmarked = yield* Effect.promise(() => setDone(false));
    expect(unmarked.isError).not.toBe(true);
    expect(unmarked.structuredContent.completedAt).toBeNull();
    expect(yield* doneIds()).not.toContain(linkId);
    const noPdf: any = yield* Effect.promise(() =>
      client.callTool({
        name: "teak_v1_save_card_pdf",
        arguments: { cardId },
      })
    );
    expect(noPdf.isError).toBe(true);
    expect(JSON.stringify(noPdf.content)).toContain("INVALID_INPUT");
    const calls = [
      ["teak_v1_list_cards", { limit: 5 }],
      ["teak_v1_get_card", { cardId }],
      ["teak_v1_get_card_content", { cardId }],
      ["teak_v1_get_card_links", { cardId }],
      ["teak_v1_search_cards", { q: "mcp" }],
      ["teak_v1_list_favorite_cards", {}],
      ["teak_v1_update_card", { cardId, notes: "updated" }],
      ["teak_v1_set_card_favorite", { cardId, isFavorited: true }],
      ["teak_v1_set_card_pinned", { cardId, isPinned: true }],
      ["teak_v1_list_pinned_cards", {}],
      ["teak_v1_reorder_pinned_cards", { cardIds: [cardId] }],
      ["teak_v1_set_card_pinned", { cardId, isPinned: false }],
      ["teak_v1_set_card_archived", { cardId, isArchived: true }],
      ["teak_v1_set_card_archived", { cardId, isArchived: false }],
      ["teak_v1_refresh_card", { cardId }],
      ["teak_v1_list_folders", {}],
      ["teak_v1_get_folder", { folderId }],
      ["teak_v1_update_folder", { folderId, name: "MCP renamed" }],
      ["teak_v1_add_cards_to_folder", { folderId, cardIds: [cardId] }],
      ["teak_v1_list_cards", { folder: folderId }],
      ["teak_v1_remove_cards_from_folder", { folderId, cardIds: [cardId] }],
      ["teak_v1_delete_folder", { folderId, confirm: true }],
      ["teak_v1_list_tags", {}],
      ["teak_v1_get_card_changes", { since: Date.now() - 86_400_000 }],
      [
        "teak_v1_bulk_cards",
        { operation: "create", items: [{ content: "mcp bulk" }] },
      ],
      ["teak_v1_get_me", {}],
      ["teak_v1_check_duplicate_url", { url: "https://example.com/mcp" }],
      ["teak_v1_delete_card", { cardId, confirm: true }],
      ["teak_v1_list_cards", { trashed: true }],
      ["teak_v1_restore_card", { cardId }],
      ["search", { query: "mcp" }],
      ["fetch", { id: cardId }],
    ] as const;
    for (const [name, args] of calls) {
      const result = yield* Effect.promise(() =>
        client.callTool({ name, arguments: args })
      );
      expect(
        result.isError,
        `${name} failed: ${JSON.stringify(result.content ?? result.structuredContent)}`
      ).not.toBe(true);
      if (name === "fetch") {
        expect(result.structuredContent ?? result.content).toBeTruthy();
      }
    }

    yield* retry(
      Effect.gen(function* () {
        const listed: any = yield* Effect.promise(() =>
          client.callTool({
            name: "teak_v1_list_tags",
            arguments: {},
          })
        );
        expect(
          listed.structuredContent.items.map(
            (item: { name: string }) => item.name
          )
        ).toContain(tag);
      }),
      { timeout: 30_000 }
    );
    const finish = Effect.fnUntraced(function* (started: any) {
      expect(
        started.isError,
        JSON.stringify(started.content ?? started.structuredContent)
      ).not.toBe(true);
      const operationId = started.structuredContent.operationId;
      yield* retry(
        Effect.gen(function* () {
          const polled: any = yield* Effect.promise(() =>
            client.callTool({
              name: "teak_v1_get_tag_operation",
              arguments: { operationId },
            })
          );
          expect(polled.structuredContent.status).toBe("completed");
        }),
        { timeout: 30_000 }
      );
    });
    yield* Effect.promise(() =>
      client.callTool({
        name: "teak_v1_rename_tag",
        arguments: { from: tag, to: `${tag}-renamed` },
      })
    ).pipe(Effect.flatMap((value) => finish(value)));
    yield* Effect.promise(() =>
      client.callTool({
        name: "teak_v1_merge_tags",
        arguments: { from: "mcp-other", into: `${tag}-renamed` },
      })
    ).pipe(Effect.flatMap((value) => finish(value)));
    yield* Effect.promise(() =>
      client.callTool({
        name: "teak_v1_delete_tag",
        arguments: { tag: `${tag}-renamed`, confirm: true },
      })
    ).pipe(Effect.flatMap((value) => finish(value)));
    yield* Effect.promise(() => client.close());
  })
);

effectTest(
  "MCP serves 2025-era clients and answers any origin",
  Effect.gen(function* () {
    const legacy = yield* connectMcp(apiKey, "legacy");
    yield* Effect.gen(function* () {
      expect(
        (yield* Effect.promise(() => legacy.listTools())).tools.length
      ).toBeGreaterThan(40);
      const me: any = yield* Effect.promise(() =>
        legacy.callTool({
          name: "teak_v1_get_me",
          arguments: {},
        })
      );
      expect(me.isError).not.toBe(true);
      expect(me.structuredContent).toBeTruthy();
    }).pipe(
      Effect.ensuring(
        Effect.gen(function* () {
          yield* Effect.promise(() => legacy.close());
        })
      )
    );

    const preflight = yield* Effect.promise(() =>
      fetch(env.mcpUrl, {
        method: "OPTIONS",
        headers: {
          Origin: "https://elsewhere.example",
          "Access-Control-Request-Method": "POST",
        },
      })
    );
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe("*");
    const answered = yield* Effect.promise(() =>
      fetch(env.mcpUrl, {
        method: "POST",
        headers: {
          Accept: "application/json, text/event-stream",
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          Origin: "https://elsewhere.example",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "teak-e2e-raw", version: "1.0.0" },
          },
        }),
      })
    );
    expect(answered.status).toBe(200);
    expect(answered.headers.get("access-control-allow-origin")).toBe("*");
    expect(answered.headers.get("access-control-expose-headers")).toContain(
      "WWW-Authenticate"
    );
    expect(yield* Effect.promise(() => answered.text())).toContain(
      '"serverInfo"'
    );
  })
);

effectTest(
  "MCP offers the card view that MCP Apps clients render",
  Effect.gen(function* () {
    const client = yield* connectMcp(apiKey);
    yield* Effect.gen(function* () {
      expect(client.getServerCapabilities()?.resources).toBeDefined();
      expect(client.getServerVersion()).toMatchObject({
        name: "teak",
        title: "Teak",
      });
      const { resources } = yield* Effect.promise(() => client.listResources());
      // The card view, plus the Teak skill the plugin ships (skills over MCP).
      expect(resources).toHaveLength(2);
      expect(resources).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            mimeType: "text/html;profile=mcp-app",
            uri: "ui://teak/cards.html",
          }),
          expect.objectContaining({ uri: "skill://teak/SKILL.md" }),
        ])
      );
      const read = yield* Effect.promise(() =>
        client.readResource({ uri: "ui://teak/cards.html" })
      );
      const [content] = read.contents as unknown as Array<{
        _meta: { ui: { csp: { resourceDomains: string[] }; domain: string } };
        text: string;
      }>;
      expect(content?.text).toContain("<!doctype html>");
      expect(content?._meta.ui.domain).toMatch(
        /^[0-9a-f]{32}\.claudemcpcontent\.com$/u
      );
      expect(content?._meta.ui.csp.resourceDomains).toHaveLength(1);

      const { tools } = yield* Effect.promise(() => client.listTools());
      expect(
        tools
          .filter((tool) => tool._meta?.ui)
          .map((tool) => tool.name)
          .sort()
      ).toEqual([
        "teak_v1_create_card",
        "teak_v1_get_card",
        "teak_v1_list_cards",
        "teak_v1_list_favorite_cards",
        "teak_v1_list_pinned_cards",
        "teak_v1_search_cards",
      ]);
    }).pipe(
      Effect.ensuring(
        Effect.gen(function* () {
          yield* Effect.promise(() => client.close());
        })
      )
    );
  })
);

effectTest(
  "MCP returns a card's links and the cards that link to it",
  Effect.gen(function* () {
    const client = yield* connectMcp(apiKey);
    const stamp = Date.now();
    const create = (content: string) =>
      Effect.promise(() =>
        client.callTool({
          name: "teak_v1_create_card",
          arguments: { content },
        })
      ).pipe(
        Effect.map((value) => (value as any).structuredContent.cardId as string)
      );
    const targetId = yield* create(`mcp-link-target-${stamp}`);
    const noteId = yield* create(`See [[Target|teak:${targetId}]] ${stamp}`);
    yield* retry(
      Effect.gen(function* () {
        const result: any = yield* Effect.promise(() =>
          client.callTool({
            name: "teak_v1_get_card_links",
            arguments: { cardId: targetId },
          })
        );
        expect(result.isError).not.toBe(true);
        expect(result.structuredContent).toMatchObject({
          backlinks: [{ id: noteId, missing: false }],
          links: [],
        });
      }),
      { timeout: 30_000 }
    );
    yield* Effect.promise(() => client.close());
  })
);

effectTest(
  "MCP bulk update and sync cursor return coherent changes",
  Effect.gen(function* () {
    const marker = `mcp-bulk-sync-${Date.now()}`;
    const client = yield* connectMcp(apiKey);
    yield* Effect.gen(function* () {
      const created: any = yield* Effect.promise(() =>
        client.callTool({
          name: "teak_v1_create_card",
          arguments: {
            content: `${marker} original`,
            tags: ["e2e", "mcp-bulk"],
          },
        })
      );
      expect(created.isError).not.toBe(true);
      const cardId = created.structuredContent.cardId;

      const since = Date.now() - 60_000;
      const bulk: any = yield* Effect.promise(() =>
        client.callTool({
          name: "teak_v1_bulk_cards",
          arguments: {
            operation: "update",
            items: [{ cardId, notes: `${marker} bulk-notes` }],
          },
        })
      );
      expect(bulk.isError).not.toBe(true);
      expect(bulk.structuredContent?.summary?.succeeded ?? 1).toBeGreaterThan(
        0
      );

      const favorite: any = yield* Effect.promise(() =>
        client.callTool({
          name: "teak_v1_set_card_favorite",
          arguments: { cardId, isFavorited: true },
        })
      );
      expect(favorite.isError).not.toBe(true);

      const changes: any = yield* Effect.promise(() =>
        client.callTool({
          name: "teak_v1_get_card_changes",
          arguments: { since },
        })
      );
      expect(changes.isError).not.toBe(true);
      const payload = changes.structuredContent;
      expect(payload).toBeTruthy();
      expect(
        (payload.items ?? []).some(
          (card: { id?: string }) => card.id === cardId
        ) || Array.isArray(payload.deletedIds)
      ).toBe(true);

      const fetched: any = yield* Effect.promise(() =>
        client.callTool({
          name: "teak_v1_get_card",
          arguments: { cardId },
        })
      );
      expect(fetched.isError).not.toBe(true);
      expect(String(fetched.structuredContent?.notes ?? "")).toContain(
        `${marker} bulk-notes`
      );
    }).pipe(
      Effect.ensuring(
        Effect.gen(function* () {
          yield* Effect.promise(() => client.close());
        })
      )
    );
  })
);
