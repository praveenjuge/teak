import type { JsonValue } from "e2e";
import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { appPath, gotoApp, reloadApp } from "../helpers/app";
import type { Browser } from "../helpers/test";
import { expect, generateTestContent, test } from "./fixtures";

declare global {
  interface Window {
    __webmcpRegistered?: { name: string; tool: unknown }[];
  }
}

const READ_TOOL_NAMES = [
  "teak_v1_search_cards",
  "teak_v1_get_card",
  "teak_v1_list_cards",
] as const;

const WRITE_TOOL_NAMES = [
  "teak_v1_create_card",
  "teak_update_tags",
  "teak_v1_set_card_favorite",
  "teak_v1_set_card_pinned",
] as const;

const IMPERATIVE_TOOL_NAMES = [...READ_TOOL_NAMES, ...WRITE_TOOL_NAMES];

const waitForImperativeTools = (browser: Browser) =>
  Effect.promise(() =>
    expect
      .poll(
        () =>
          browser.evaluate(
            (names: string[]) =>
              names.every((name) =>
                (window.__webmcpRegistered ?? []).some(
                  (entry) =>
                    entry.name === name &&
                    typeof (entry.tool as { execute?: unknown } | undefined)
                      ?.execute === "function"
                )
              ),
            [...IMPERATIVE_TOOL_NAMES]
          ),
        { timeout: 30_000 }
      )
      .toBe(true)
  );

type ToolOutcome =
  | { ok: true; result: JsonValue }
  | { error: string; ok: false };

const settleTool = (browser: Browser, name: string, input: JsonValue) =>
  Effect.promise(() =>
    browser.evaluate(
      async ([toolName, toolInput]: [
        string,
        JsonValue,
      ]): Promise<ToolOutcome> => {
        const entry = (window.__webmcpRegistered ?? []).find(
          (registered) => registered.name === toolName
        );
        const tool = entry?.tool as {
          execute: (
            input: unknown,
            options: { signal: AbortSignal }
          ) => Promise<JsonValue | undefined>;
        };
        try {
          const result = await tool.execute(toolInput, {
            signal: new AbortController().signal,
          });
          return { ok: true, result: result ?? null };
        } catch (error) {
          return {
            error: error instanceof Error ? error.message : String(error),
            ok: false,
          };
        }
      },
      [name, input]
    )
  );

const executeTool = Effect.fnUntraced(function* (
  browser: Browser,
  name: string,
  input: JsonValue
) {
  const outcome = yield* settleTool(browser, name, input);
  if (!outcome.ok) {
    return yield* Effect.die(new Error(`${name} rejected: ${outcome.error}`));
  }
  return outcome.result as unknown;
});

const toolError = Effect.fnUntraced(function* (
  browser: Browser,
  name: string,
  input: JsonValue
) {
  const outcome = yield* settleTool(browser, name, input);
  expect(outcome.ok).toBe(false);
  return outcome.ok ? "" : outcome.error;
});

test.describe("WebMCP", () => {
  test("serves a Permissions-Policy that leaves WebMCP tools at their same-origin default", ({
    browser,
    webAccount: _signedIn,
  }) =>
    runSpec(
      Effect.gen(function* () {
        const home = browser.waitForResponse(appPath("/"));
        yield* gotoApp(browser, "/sign-in");
        const response = yield* Effect.promise(() => home);
        expect(response.status).toBe(200);
        // `tools` defaults to self; naming it makes Chromium without the WebMCP
        // origin trial log an error on every page.
        expect(response.headers["permissions-policy"]).toContain("camera=()");
        expect(response.headers["permissions-policy"]).not.toContain("tools=");
      })
    ));

  test.describe("authenticated tools", () => {
    test.beforeEach(({ browser, screen, webAccount: _signedIn }) =>
      runSpec(
        Effect.gen(function* () {
          yield* Effect.promise(() =>
            browser.addInitScript(() => {
              window.__webmcpRegistered = [];
              const doc = document as Document & {
                modelContext?: {
                  registerTool: (tool: { name: string }) => Promise<void>;
                };
              };
              // Models two spec behaviors the page relies on: the browser derives
              // declarative tools from annotated forms, and registerTool rejects
              // duplicate names. Syncing on every call keeps a form rename that
              // collides with an imperative tool failing loudly.
              doc.modelContext = {
                registerTool: (tool) => {
                  const registered = window.__webmcpRegistered ?? [];
                  for (const form of document.querySelectorAll(
                    "form[toolname]"
                  )) {
                    const name = form.getAttribute("toolname");
                    if (
                      name &&
                      !registered.some((entry) => entry.name === name)
                    ) {
                      registered.push({
                        name,
                        tool: { name, declarative: true },
                      });
                    }
                  }
                  if (registered.some((entry) => entry.name === tool.name)) {
                    return Promise.reject(
                      new Error(`duplicate tool name: ${tool.name}`)
                    );
                  }
                  registered.push({ name: tool.name, tool });
                  window.__webmcpRegistered = registered;
                  return Promise.resolve();
                },
              };
            })
          );
          yield* reloadApp(browser);
          yield* Effect.promise(() =>
            expect(
              screen.getByRole("textbox", "Markdown content", { exact: false })
            ).toBeVisible()
          );
        })
      )
    );

    test("annotates the search box as a declarative WebMCP form", ({
      browser,
    }) =>
      runSpec(
        Effect.gen(function* () {
          const form = browser.locator('form[toolname="teak_search_form"]');
          yield* Effect.promise(() => expect(form).toBeVisible());
          yield* Effect.promise(() =>
            expect(form).toHaveAttribute("tooldescription", /fill.*search box/i)
          );
          expect(
            yield* Effect.promise(() => form.getAttribute("toolautosubmit"))
          ).not.toBeNull();
          const query = browser.locator(
            'form[toolname="teak_search_form"] input[name="q"]'
          );
          yield* Effect.promise(() => expect(query).toBeVisible());
          expect(
            yield* Effect.promise(() =>
              query.getAttribute("toolparamdescription")
            )
          ).not.toBeNull();
        })
      ));

    test("registers declarative and imperative tools without name collisions", ({
      browser,
    }) =>
      runSpec(
        Effect.gen(function* () {
          yield* waitForImperativeTools(browser);
          const names = yield* Effect.promise(() =>
            browser.evaluate(() =>
              (window.__webmcpRegistered ?? []).map((entry) => entry.name)
            )
          );
          expect(names).toContain("teak_search_form");
          for (const name of IMPERATIVE_TOOL_NAMES) {
            expect(names).toContain(name);
          }
          expect(new Set(names).size).toBe(names.length);
        })
      ));

    test("marks write tools consequential", ({ browser }) =>
      runSpec(
        Effect.gen(function* () {
          yield* waitForImperativeTools(browser);
          const annotations = yield* Effect.promise(() =>
            browser.evaluate(
              (names: string[]) =>
                (window.__webmcpRegistered ?? [])
                  .filter((entry) => names.includes(entry.name))
                  .map(
                    (entry) =>
                      (
                        entry.tool as {
                          annotations?: Record<string, JsonValue>;
                        }
                      ).annotations ?? null
                  ),
              [...WRITE_TOOL_NAMES]
            )
          );
          expect(annotations).toEqual(
            WRITE_TOOL_NAMES.map(() => ({ consequentialHint: true }))
          );
        })
      ));

    test("marks read tools read-only with untrusted output", ({ browser }) =>
      runSpec(
        Effect.gen(function* () {
          yield* waitForImperativeTools(browser);
          const annotations = yield* Effect.promise(() =>
            browser.evaluate(
              (names: string[]) =>
                (window.__webmcpRegistered ?? [])
                  .filter((entry) => names.includes(entry.name))
                  .map(
                    (entry) =>
                      (
                        entry.tool as {
                          annotations?: Record<string, JsonValue>;
                        }
                      ).annotations ?? null
                  ),
              [...READ_TOOL_NAMES]
            )
          );
          expect(annotations).toEqual(
            READ_TOOL_NAMES.map(() => ({
              readOnlyHint: true,
              untrustedContentHint: true,
            }))
          );
        })
      ));

    test("search tool executes against the signed-in session", ({ browser }) =>
      runSpec(
        Effect.gen(function* () {
          yield* waitForImperativeTools(browser);
          const result = (yield* executeTool(browser, "teak_v1_search_cards", {
            q: "qxjklwzmnv",
            limit: 5,
          })) as { items: unknown[]; total: number };
          expect(result.items).toEqual([]);
          expect(result.total).toBe(0);
        })
      ));

    test("get tool refuses an unknown card", ({ browser }) =>
      runSpec(
        Effect.gen(function* () {
          yield* waitForImperativeTools(browser);
          expect(
            yield* toolError(browser, "teak_v1_get_card", {
              cardId: "000000000000000000000000",
            })
          ).toMatch(/not found/i);
        })
      ));

    test("create tool creates a card the get tool reads", ({ browser }) =>
      runSpec(
        Effect.gen(function* () {
          yield* waitForImperativeTools(browser);
          const content = generateTestContent("WebMCP create");
          const created = (yield* executeTool(browser, "teak_v1_create_card", {
            content,
            cardType: "text",
          })) as { cardId: string };
          expect(typeof created.cardId).toBe("string");

          const fetched = (yield* executeTool(browser, "teak_v1_get_card", {
            cardId: created.cardId,
          })) as { content: string; type: string };
          expect(fetched.content).toContain(content);
          expect(fetched.type).toBe("text");
        })
      ));

    test("tags tool adds and removes tags", ({ browser }) =>
      runSpec(
        Effect.gen(function* () {
          yield* waitForImperativeTools(browser);
          const tag = `e2e-tag-${Date.now().toString(36)}`;
          const created = (yield* executeTool(browser, "teak_v1_create_card", {
            content: generateTestContent("WebMCP tags"),
          })) as { cardId: string };

          const added = (yield* executeTool(browser, "teak_update_tags", {
            add: [tag],
            cardId: created.cardId,
          })) as { tags: string[] };
          expect(added.tags).toContain(tag);

          const removed = (yield* executeTool(browser, "teak_update_tags", {
            cardId: created.cardId,
            remove: [tag],
          })) as { tags: string[] };
          expect(removed.tags).not.toContain(tag);
        })
      ));

    test("favorite tool sets and clears the flag", ({ browser }) =>
      runSpec(
        Effect.gen(function* () {
          yield* waitForImperativeTools(browser);
          const created = (yield* executeTool(browser, "teak_v1_create_card", {
            content: generateTestContent("WebMCP favorite"),
          })) as { cardId: string };

          const favorited = (yield* executeTool(
            browser,
            "teak_v1_set_card_favorite",
            { cardId: created.cardId, isFavorited: true }
          )) as { isFavorited: boolean };
          expect(favorited.isFavorited).toBe(true);

          const fetched = (yield* executeTool(browser, "teak_v1_get_card", {
            cardId: created.cardId,
          })) as { isFavorited: boolean };
          expect(fetched.isFavorited).toBe(true);

          const unfavorited = (yield* executeTool(
            browser,
            "teak_v1_set_card_favorite",
            { cardId: created.cardId, isFavorited: false }
          )) as { isFavorited: boolean };
          expect(unfavorited.isFavorited).toBe(false);
        })
      ));

    test("list tool lists newest cards first", ({ browser }) =>
      runSpec(
        Effect.gen(function* () {
          yield* waitForImperativeTools(browser);
          const first = (yield* executeTool(browser, "teak_v1_create_card", {
            content: generateTestContent("WebMCP recent first"),
          })) as { cardId: string };
          const second = (yield* executeTool(browser, "teak_v1_create_card", {
            content: generateTestContent("WebMCP recent second"),
          })) as { cardId: string };

          const result = (yield* executeTool(browser, "teak_v1_list_cards", {
            limit: 50,
          })) as { items: { createdAt: number; id: string }[] };
          const ids = result.items.map((item) => item.id);
          expect(ids).toContain(first.cardId);
          expect(ids).toContain(second.cardId);
          expect(ids.indexOf(second.cardId)).toBeLessThan(
            ids.indexOf(first.cardId)
          );

          const limited = (yield* executeTool(browser, "teak_v1_list_cards", {
            limit: 1,
          })) as { items: unknown[] };
          expect(limited.items).toHaveLength(1);
        })
      ));

    test("write tools reject invalid input and unknown cards", ({ browser }) =>
      runSpec(
        Effect.gen(function* () {
          yield* waitForImperativeTools(browser);
          expect(
            yield* toolError(browser, "teak_v1_create_card", { content: "   " })
          ).toMatch(/`content`/);
          expect(
            yield* toolError(browser, "teak_update_tags", {
              cardId: "whatever",
            })
          ).toMatch(/add.*remove|empty/i);
          expect(
            yield* toolError(browser, "teak_v1_set_card_favorite", {
              cardId: "000000000000000000000000",
              isFavorited: true,
            })
          ).toMatch(/not found/i);
        })
      ));
  });
});
