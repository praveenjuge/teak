#!/usr/bin/env bun
/**
 * Renders Teak's MCP App (the card view, `ui://teak/cards.html`) the way an
 * MCP Apps host such as Claude does, with real results from the running
 * stack's MCP server, and saves a screenshot of each view.
 *
 * It reads the view with `resources/read`, puts it in a sandboxed frame under
 * a Content-Security-Policy built from the resource's own `_meta.ui.csp`,
 * answers the view's `ui/initialize` with a theme, a locale and the tool's
 * name, then sends the tool's input and result. It clicks the first card or
 * "Open in Teak" and records the `ui/open-link` request.
 *
 * Usage (after `scripts/api-key.ts mint`):
 *   bun .agents/skills/verify-teak/scripts/mcp-app-host.ts <evidence-dir> [marker]
 * With a marker it also saves https://example.com/<marker> tagged with it, to
 * show the save confirmation; delete that card in cleanup.
 *
 * Exits 1 when a view breaks the CSP, throws, or shows a broken image.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Effect } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
// eslint-disable-next-line import/no-extraneous-dependencies -- playwright-core comes with packages/tests, which this script runs beside.
import { chromium } from "playwright-core";
import { loopbackUrl } from "../../../../scripts/lib/e2e-session.ts";

const ROOT = join(import.meta.dir, "../../../..");
const keyFile = JSON.parse(
  readFileSync(join(ROOT, ".agents/.state/verify/api-key.json"), "utf8")
) as { apiUrl: string; key: string };

const [evidence, marker] = process.argv.slice(2);
if (!evidence) {
  console.error("Usage: mcp-app-host.ts <evidence-dir> [marker]");
  process.exit(2);
}
mkdirSync(evidence, { recursive: true });

type JsonObject = Record<string, unknown>;

let nextId = 1;
const rpc = Effect.fnUntraced(function* (method: string, params: JsonObject) {
  const client = yield* HttpClient.HttpClient;
  const response = yield* client.execute(
    HttpClientRequest.post(
      loopbackUrl(`${keyFile.apiUrl}/mcp`, keyFile.apiUrl)
    ).pipe(
      HttpClientRequest.bearerToken(keyFile.key),
      HttpClientRequest.setHeader(
        "accept",
        "application/json, text/event-stream"
      ),
      HttpClientRequest.bodyJsonUnsafe({
        id: nextId++,
        jsonrpc: "2.0",
        method,
        params,
      })
    )
  );
  const body = (yield* response.json) as {
    error?: unknown;
    result?: JsonObject;
  };
  if (body.error || !body.result) {
    return yield* Effect.fail(`${method}: ${JSON.stringify(body.error)}`);
  }
  return body.result;
});

const callTool = (name: string, args: JsonObject) =>
  rpc("tools/call", { arguments: args, name }).pipe(
    Effect.map((result) => ({ input: args, name, result }))
  );

const load = Effect.gen(function* () {
  const resource = (
    (yield* rpc("resources/read", { uri: "ui://teak/cards.html" }))
      .contents as {
      _meta: { ui: { csp: { resourceDomains: string[] } } };
      text: string;
    }[]
  )[0];
  if (!resource) {
    return yield* Effect.fail("resources/read returned no contents");
  }
  const policy = [
    "default-src 'none'",
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
    `img-src ${resource._meta.ui.csp.resourceDomains.join(" ")} data:`,
    "connect-src 'none'",
  ].join("; ");
  const view = resource.text.replace(
    "<head>",
    `<head><meta http-equiv="Content-Security-Policy" content="${policy}">`
  );

  const search = yield* callTool("teak_v1_search_cards", {
    limit: 12,
    q: "design",
  });
  const items = ((search.result.structuredContent as JsonObject).items ??
    []) as JsonObject[];
  const first = items.find((item) => item.type === "link") ?? items[0];
  const scenarios: [string, typeof search][] = [
    ["search", search],
    [
      "favorites",
      yield* callTool("teak_v1_list_favorite_cards", { limit: 12 }),
    ],
    [
      "recent",
      yield* callTool("teak_v1_list_cards", { limit: 12, sort: "newest" }),
    ],
  ];
  if (first) {
    scenarios.push([
      "detail",
      yield* callTool("teak_v1_get_card", { cardId: first.id }),
    ]);
  }
  if (marker) {
    scenarios.push([
      "saved",
      yield* callTool("teak_v1_create_card", {
        tags: [marker],
        url: `https://example.com/${marker}`,
      }),
    ]);
  }
  writeFileSync(
    join(evidence, "mcp-app-results.json"),
    JSON.stringify(scenarios, null, 2)
  );

  return { view, scenarios };
});

const hostPage = (
  theme: string
) => `<!doctype html><html><body style="margin:0;padding:16px;background:${theme === "dark" ? "#262624" : "#faf9f5"}">
<iframe id="view" sandbox="allow-scripts" style="border:0;width:648px;height:120px"></iframe>
<script>
  const frame = document.getElementById("view");
  window.__opened = [];
  window.addEventListener("message", (event) => {
    const m = event.data;
    if (event.source !== frame.contentWindow || !m || m.jsonrpc !== "2.0") return;
    const s = window.__scenario;
    const reply = (result) => frame.contentWindow.postMessage({ jsonrpc: "2.0", id: m.id, result }, "*");
    const notify = (method, params) => frame.contentWindow.postMessage({ jsonrpc: "2.0", method, params }, "*");
    if (m.method === "ui/initialize") reply({ protocolVersion: m.params.protocolVersion, hostInfo: { name: "verify-teak", version: "1" }, hostCapabilities: { openLinks: {} }, hostContext: { theme: s.theme, locale: s.locale, displayMode: "inline", toolInfo: { tool: { name: s.name, inputSchema: { type: "object" } } } } });
    if (m.method === "ui/notifications/initialized") { notify("ui/notifications/tool-input", { arguments: s.input }); notify("ui/notifications/tool-result", s.result); }
    if (m.method === "ui/notifications/size-changed") { frame.style.height = m.params.height + "px"; window.__height = m.params.height; }
    if (m.method === "ui/open-link") { window.__opened.push(m.params.url); reply({}); }
  });
</script></body></html>`;

const render = Effect.gen(function* () {
  const { view, scenarios } = yield* load;
  const browser = yield* Effect.acquireRelease(
    Effect.tryPromise(() => chromium.launch()),
    (browser) => Effect.promise(() => browser.close())
  );
  const report: JsonObject[] = [];
  for (const [theme, locale] of [
    ["light", "en-US"],
    ["dark", "en-US"],
    ["light", "ja-JP"],
  ] as const) {
    for (const [label, call] of scenarios) {
      yield* Effect.scoped(
        Effect.gen(function* () {
          const page = yield* Effect.acquireRelease(
            Effect.tryPromise(() =>
              browser.newPage({
                colorScheme: theme,
                deviceScaleFactor: 2,
                viewport: { height: 1000, width: 680 },
              })
            ),
            (page) => Effect.promise(() => page.close())
          );
          const problems: string[] = [];
          page.on("console", (message) => {
            if (/Content Security Policy|Refused/iu.test(message.text())) {
              problems.push(message.text());
            }
          });
          page.on("pageerror", (error) => problems.push(error.message));
          yield* Effect.tryPromise(() => page.setContent(hostPage(theme)));
          yield* Effect.tryPromise(() =>
            page.evaluate(
              ([scenario, html]) => {
                (window as unknown as { __scenario: unknown }).__scenario =
                  scenario;
                (document.getElementById("view") as HTMLIFrameElement).srcdoc =
                  html;
              },
              [{ ...call, locale, theme }, view] as const
            )
          );
          yield* Effect.tryPromise(() =>
            page.waitForFunction(
              () =>
                ((window as unknown as { __height?: number }).__height ?? 0) >
                40,
              null,
              { timeout: 15_000 }
            )
          );
          const frame = page.frames()[1];
          if (!frame) {
            return yield* Effect.fail("MCP app frame did not load");
          }
          yield* Effect.ignore(
            Effect.tryPromise(() =>
              frame.waitForFunction(
                () => [...document.images].every((image) => image.complete),
                null,
                { timeout: 15_000 }
              )
            )
          );
          const images = yield* Effect.tryPromise(() =>
            frame.evaluate(() =>
              [...document.images].map((image) => image.naturalWidth > 0)
            )
          );
          const button = yield* Effect.tryPromise(() =>
            frame.$("button.tile, button.primary")
          );
          if (button) {
            yield* Effect.tryPromise(() => button.click());
            yield* Effect.ignore(
              Effect.tryPromise(() =>
                page.waitForFunction(
                  () =>
                    (window as unknown as { __opened: string[] }).__opened
                      .length > 0,
                  null,
                  { timeout: 300 }
                )
              )
            );
          }
          const file = `mcp-app-${label}-${theme}-${locale}.png`;
          yield* Effect.tryPromise(() =>
            page.screenshot({ fullPage: true, path: join(evidence, file) })
          );
          const brokenImages = images.filter((ok) => !ok).length;
          report.push({
            brokenImages,
            file,
            images: images.length,
            opened: yield* Effect.tryPromise(() =>
              page.evaluate(
                () => (window as unknown as { __opened: string[] }).__opened
              )
            ),
            problems,
            view: label,
          });
        })
      );
    }
  }

  writeFileSync(
    join(evidence, "mcp-app-report.json"),
    JSON.stringify(report, null, 2)
  );
  for (const row of report) {
    console.log(
      `${row.file}: ${row.images} images (${row.brokenImages} broken), ${(row.problems as string[]).length} problems, opened ${(row.opened as string[]).join(" ") || "-"}`
    );
  }
  const savedId = scenarios.find(([label]) => label === "saved")?.[1].result
    .structuredContent as JsonObject | undefined;
  if (savedId?.cardId) {
    console.log(`saved card ${savedId.cardId}: delete it in cleanup`);
  }
  return report.some(
    (row) =>
      (row.problems as string[]).length > 0 || Number(row.brokenImages) > 0
  )
    ? 1
    : 0;
});

process.exitCode = await Effect.runPromise(
  render.pipe(
    Effect.scoped,
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
    Effect.provide(FetchHttpClient.layer)
  )
);
