# Teak in Claude

Claude connects to Teak's MCP server through the connector directory or a custom connector; Claude Code can also install Teak's plugin (a Teak skill plus `/teak:save`, `/teak:search`, `/teak:recent`). MCP Apps clients render the cards as Teak cards, not JSON.

## Sub-features

- `mcp-app-resource`: `resources/list` has one resource, `ui://teak/cards.html` (`text/html;profile=mcp-app`). `resources/read` returns its HTML with `_meta.ui`: `csp.resourceDomains` only the deployment's files origin (`https://files.teakvault.com` in production, the local Core Worker on a stack), `connectDomains` empty, `prefersBorder: true`, and `domain` the first 32 hex characters of the MCP URL's SHA-256 plus `.claudemcpcontent.com`. Any other `uri`: `-32602` (invalid params), naming the `uri`.
- `mcp-app-tools` (**Tools**): exactly `teak_v1_search_cards`, `teak_v1_list_cards`, `teak_v1_list_favorite_cards`, `teak_v1_get_card`, `teak_v1_create_card` carry `_meta.ui.resourceUri` (and `ui/resourceUri`).
- `mcp-app-views`: "Results for “<q>”" with a count, "Favorites", "Recent cards", one card (image, summary, notes, tags, "Open in Teak", "Visit source"), and "Saved to Teak" (or "Already in Teak, moved to the top"). Notes and quotes show plain text without a repeated title; palettes their colors; untitled cards their type or site. A click or "Open in Teak" sends `ui/open-link` with the card's `appUrl`.
- `mcp-app-host`: follows the host's theme and language (the eight; `pt-PT` → Portuguese (Brazil), `zh-CN` → Simplified Chinese, others → English) and reports its height.
- `claude-plugin` (**Plugin**), `demo-seed` (**Seed**: `scripts/seed/seed-demo-account.ts` adds ~45 cards, six images, three folders, a smart folder and favorites).

## How to get to it (user POV)

- Claude: Settings → Connectors → Teak (or a custom connector with the MCP URL). A cloud session can't drive Claude; use `scripts/mcp-app-host.ts`.
- Claude Code: `/plugin marketplace add praveenjuge/teak`, `/plugin install teak@teak`, `/teak:search <words>`.
- MCP: `POST <apiOrigin>/mcp` with an API key ([api-cli-mcp](./api-cli-mcp.md)).

## Driving it with curl, scripts/mcp-app-host.ts and the claude CLI

Mint a key (`bun .agents/skills/verify-teak/scripts/api-key.ts mint`); `SITE`, `H` and `E` as in [api-cli-mcp](./api-cli-mcp.md).

- **Resource.** `curl -sS "${H[@]}" $SITE/mcp -d '{"jsonrpc":"2.0","id":1,"method":"resources/list"}'` lists it. `… -d '{"jsonrpc":"2.0","id":2,"method":"resources/read","params":{"uri":"ui://teak/cards.html"}}' > $E/resources-read.json`: check `.result.contents[0]._meta.ui`. The expected domain hashes `<WORKOS_RESOURCE_ORIGIN>/mcp` (`https://teakvault.com/mcp` when unset, as locally): `node -e 'console.log(require("crypto").createHash("sha256").update("https://teakvault.com/mcp").digest("hex").slice(0,32))'`. `text` equals `TEAK_APP_HTML` in `packages/shared/mcp/appHtml.generated.ts`.
- **End to end.** `bun run --cwd packages/tests e2e src/journey/20-raycast-claude.e2e.ts` checks **Resource** exactly (the domain from the server's own protected-resource metadata) and `-32602` for another `uri`.
- **Tools.** `… -d '{"jsonrpc":"2.0","id":3,"method":"tools/list"}' | jq '[.result.tools[] | select(._meta) | .name]'`: the five.
- **Views.** `bun .agents/skills/verify-teak/scripts/mcp-app-host.ts $E verify-<run-id>` runs search ("design"), favorites, recent, get and create (`https://example.com/<marker>`) in light, dark and Japanese under the CSP, saves `mcp-app-<view>-<theme>-<locale>.png` and `mcp-app-report.json`, and exits 1 on any problem or broken image. `ja-JP` shots are all Japanese.
- **Plugin.** `CFG=$(mktemp -d)`; `claude plugin validate ./plugins/teak && claude plugin validate .`; `CLAUDE_CONFIG_DIR=$CFG claude plugin marketplace add ./`; `CLAUDE_CONFIG_DIR=$CFG claude plugin install teak@teak`; `CLAUDE_CONFIG_DIR=$CFG claude plugin list` (teak 1.0.x, enabled). Write an MCP config (scratch folder, mode 600) with server `teak` at `$SITE/mcp` and `Authorization: Bearer <key>`, then `CLAUDE_CONFIG_DIR=$CFG claude -p "/teak:search design" --strict-mcp-config --mcp-config <file> --allowedTools mcp__teak__teak_v1_search_cards --output-format stream-json --verbose --max-turns 6`: a `teak_v1_search_cards` call with `q: "design"` and real titles. Delete the config.
- **Seed.** `bun --no-env-file run scripts/seed/seed-demo-account.ts --api $SITE --dry-run` lists what it would save. For real: snapshot `GET $SITE/v1/cards?limit=100` ids and `GET $SITE/v1/folders`, run twice (second: "Saved 0 cards"), then permanently delete new cards and the folders Design inspiration, Reading list, Redesign, Palettes.

## Gotchas

- After changing `packages/mcp-app`, `bun run build` there regenerates `packages/shared/mcp/appHtml.generated.ts` (its test fails if stale); the Core Worker reloads it on save.
- Locally `appUrl` points at `TEAK_DEV_APP_URL`, which `bun run dev` sets on the Core Worker.
- Link screenshots saved before 31 Oct 2026 can be unstyled: old data, not the view.
- The plugin's own server (`https://teakvault.com/mcp`) needs OAuth, which a cloud session can't complete; use the API-key config. The consent flow is checked by hand before directory submission (`.agents/runbooks/claude-directory.md`).
- `scripts/mcp-app-host.ts` can't prove how Claude sizes or frames the view.
