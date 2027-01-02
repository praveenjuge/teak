# Backend, API, CLI and MCP

## API, CLI and MCP

User docs: [API](../../../../apps/docs/content/docs/%28developers%29/api.mdx), [MCP](../../../../apps/docs/content/docs/%28developers%29/mcp.mdx), [CLI](../../../../apps/docs/content/docs/%28apps%29/cli.mdx).

- `api-auth`, `api-cards`, `api-tag-ops`, `api-tag-limits`, `api-uploads`, `api-transcripts`, `api-limits`, `api-errors`, `api-folder-rules`, `api-duplicate`, `api-resave`, `mcp-tools`, `mcp-validation`, `cli-cards`, `cli-changes`, `cli-empty`, `cli-reliability`, `cli-design`, `cli-guidelines`

**Reach it:**

- REST: `<apiOrigin>/v1/...` (`urls.apiOrigin` from `bun run dev --status`) with `Authorization: Bearer <key>`; production `https://teakvault.com/api/...`; OpenAPI at `/openapi.json`.
- CLI: `bun apps/cli/src/index.ts …` with `TEAK_API_KEY` and `TEAK_API_URL`.
- MCP: `POST <apiOrigin>/mcp`, JSON-RPC, same key.
- Keys: Settings → Integrations → API keys ([settings](./web.md#settings)) or `scripts/api-key.ts`.

**Proved by** `bunx e2e run src/journey/03-api.e2e.ts src/journey/04-cli.e2e.ts src/journey/05-mcp.e2e.ts src/journey/06-security.e2e.ts src/journey/14-organize.e2e.ts src/journey/19-api-edge.e2e.ts` from `e2e` (REST create, REST search, REST delete, CLI, MCP).

*Driving it with curl, the CLI and scripts/api-key.ts.*

Preconditions: the dev stack runs; then

```bash
bun .agents/skills/verify-teak/scripts/api-key.ts mint
export TEAK_API_KEY="$(jq -r .key .agents/.state/verify/api-key.json)"
export TEAK_API_URL="$(jq -r .apiUrl .agents/.state/verify/api-key.json)" SITE="$(jq -r .apiUrl .agents/.state/verify/api-key.json)"
E=.agents/.state/verify/<run-id> && mkdir -p "$E"
```

Save each step's output to `$E/<step>.txt`. Below, `A=(-H "Authorization: Bearer $TEAK_API_KEY" -H "Content-Type: application/json")`, `T="bun apps/cli/src/index.ts"`, `M=verify-<run-id>`.

Steps:

- **REST card order.** `sort=title` lists A–Z ("Item 2" before "Item 10"), `site` by host then title, `updated` by `updatedAt`, `opened` by the last `POST /v1/cards/<id>/opened` (session only, `204`), then unopened by save date. Paging lists each card once.
- **REST saved order.** With `ordering-saved` (make the pack's cards by hand; no seed makes it), `?tag=scenario-ordering-saved&include=content` lists `…/resaved#…` first, last with `&sort=oldest`; `createdAfter=<ms a week ago>` lists it and `…/two-days`.
- **REST tag limits.** 101 tags: 400 "A card can have at most 100 tags"; a 65-character tag: "Each tag must be at most 64 characters". `["  Design ","design","DESIGN","","  ","ux"]` saves `["Design","ux"]`. In bulk only that item fails.
- **REST tag ops.** `POST $SITE/v1/tags/delete` with an unused 70-character `tag`: 404 "Tag not found"; `rename` with a 65-character `to`: 400.
- **Duplicate check.** With `url-variants` (make the pack's cards by hand; no seed makes it), `GET $SITE/v1/cards/duplicate?url=<url, encoded>` finds a card for `http://` or `https://`, `www.`, `utm_…`, `:443` and a plain fragment, and answers `null` for another query value, an app route (`#/other`), or a port of the other scheme. `$T cards duplicate '<url>'` prints the id (exit 0) or "No card saves this URL" (exit 4).

- **Re-save.** With `resave` (make the pack's cards by hand; no seed makes it), `POST $SITE/v1/cards` with an archived link's variant: `resaved: true`, `wasArchived: true`, `isArchived: false`, its tags ignored, `savedAt` now, first in the list. A trashed link, or text around a link, makes a new card. The same `Idempotency-Key` twice leaves `savedAt` alone. `$T add <url>` says "Already in Teak, moved to the top: <id>", MCP `teak_v1_create_card` too. At 200 of 200 cards a re-save works and a new link is 400 `CARD_LIMIT_REACHED`.
- **Folder rules.** Fake AI; account and key from `createApiAccount` in `e2e/src/helpers/app.ts`. Save a sourdough note, `$T folders create "$M Baking" --auto-tag baking --auto-file sourdough`, `$T folders rule-run "$M Baking" --wait`: "filed 1 card, tagged 1 card  (can be undone)". A new sourdough note is filed once its metadata is `completed`. A card removed by hand stays out after a refresh. MCP `teak_v1_undo_folder_rule_run` ends `undone`. `{"autoFileQuery":"mood:calm"}`: 400; `autoTags` on a smart folder: 400 "Only manual folders have rules"; a 51st ruled folder: 409 `RULE_LIMIT`.
- **CLI changes.** `$T cards changes --since 1d --limit 3`: three lines, `Next page: --next …` on stderr; `--since` just before a permanent delete prints `deleted <id>`.
- **Uploads that make their own card.** `POST $SITE/v1/uploads` with `"card":{"saveId":"verify-<run-id>","tags":["verify"]}`, then only the `PUT`: its JSON has `data.cardId`. `POST $SITE/v1/cards` with that `fileKey`, or the first call again, answers the same `cardId`: one card in all. A broken `.svg` ends `failed` with `file_unreadable`, and its refresh answers `409`.
- **REST transcript.** `?type=audio`: "Brand refresh voice memo.m4a" has `aiTranscript` only with `include=processing` or on `GET /v1/cards/<id>`; `?q=crowded&mode=keyword` lists only it.
- **REST search words.** A note "日本語のメモ" is found by `?q=メモ`; `?q=it's&mode=keyword` lists only cards that say "it's", not every word starting with "s".
- **REST limit.** `limit=1000` answers 100 items and `hasMore`; `0`, empty, `abc` and `2.5` are 400 "must be a whole number from 1 to 100". A wrong `type`, `hue`, `style`, `cursor`, `since` or `createdAfter` is a 400 naming the parameter; `hue=violet` (an alias) works.
- **MCP notifications.** `curl -sS -i "${H[@]}" $SITE/mcp -d '[{"jsonrpc":"2.0","method":"notifications/initialized"}]'`: `202`, empty; with a `ping` too: `200` with only the ping's reply.
- **MCP validation.** `teak_v1_search_cards` `{"query":"x"}`: "INVALID_INPUT: Unknown argument `query`; this tool takes `q`". A missing or wrong field is named once, with what it takes. `{"jsonrpc":"2.0","method":"ping"}`: `202`; with `"id":true`: `-32600`, `id: null`.
- **REST errors.** A wrong method: `405` with `Allow`; an unknown route: JSON `404` with `Access-Control-Allow-Origin: *`. `notes` of 262,145 characters or `content` over 512 KiB: 400 `CONTENT_TOO_LARGE`.
- **CLI reliability.** `(sleep 30) | $T --json add --url https://example.com/verify-<run-id>` returns at once. `touch $E/x.zip && $T export -o $E/x.zip` exits 2 with "--force" and starts no export. A missing `--file` exits 2 "no file at …" with no request.
- **CLI design.** `$T ls --tag $M | cat -A`: one tab-separated line a card, ending in an ISO time. `$T --json --fields id,tags ls --tag $M`: only those. `--dry-run` on `tags rename` and `cards bulk` changes nothing. `CLAUDECODE=1 $T tags delete $M`: exit 2 "add --yes to confirm". `$T restore <id> cnoexist000000000000000000`: "1 of 2 cards done; 1 failed.", exit 4.
- **CLI guidelines.** Notes holding `\033]0;owned\007` print without the escape, and as `\u001b` in JSON. `TEAK_API_KEY= $T help --json` needs no key. `$T download <file-id> -o - | wc -c` is the file's size. `printf '%s' "$TEAK_API_KEY" | TEAK_API_KEY= $T --api-key - whoami`: the account. Ctrl+C on `$T export --wait` exits 130 and the export goes on. `script -qc "$T ls --tag $M" /dev/null` has a header; piped, none.
- **Unauthenticated.** `POST $SITE/mcp` and `GET $SITE/v1/me` without a key: 401.
- **Key state.** `bun .agents/skills/verify-teak/scripts/api-key.ts check`: 200 (401 once revoked).
- **Cleanup.** Find the marker on the web too ([find](./web.md#find)), then permanently delete the run's cards and `bun .agents/skills/verify-teak/scripts/api-key.ts revoke`.
- **Covered by unit tests.** Every CLI message, exit code and `--json` shape: `apps/cli/src/commands.test.ts` and `design.test.ts`. Bulk rules and MCP and REST validation: the tests beside `apps/backend/src/backend`.

**Gotchas:**

- Without `TEAK_API_URL` the CLI targets production; use `urls.apiOrigin` with no `/v1` or `/api` suffix.
- `?permanent=true` on a card not in Trash: 409 `NOT_IN_TRASH`.
- Default hybrid search lists related cards; use `mode=keyword` / `--mode keyword` for exact checks.
- Hex colors and quoted text are reclassified after creation; `"cardType":"text"` pins the type.
- `--permanent` needs `--yes` outside a terminal or under `CLAUDECODE`. Exit codes: 0 ok, 1 API error or `--wait` timeout, 2 usage, 3 auth, 4 not found, 5 rate limited, 130 Ctrl+C.
- Past a free account's limit (e.g. after `shuffle-partial`), every create is 400 `CARD_LIMIT_REACHED` before tag checks.
- MCP is stateless JSON-RPC answered as Server-Sent Events (`event: message` / `data: {…}`); it needs `Content-Type: application/json` (415) and an `Accept` with both `application/json` and `text/event-stream` (406). `initialize` with an unknown `protocolVersion` answers Teak's latest, never the one sent.
- Never paste the key anywhere; write `<redacted>`.

## Old app versions

User docs: [Architecture → Public API and MCP](../../../../apps/docs/content/docs/%28open-source%29/architecture.mdx#public-api-and-mcp).

Apple and Android builds older than 1.1.0 called `POST /app/<module>/<name>`. Only the route they read the minimum version from is left, so they show "Update Teak".

- `app-api-retired`

**Reach it:** `$SITE/app/...`, with `SITE` as `https://teakvault.com/api` or `urls.apiOrigin`.

**Proved by** `bun test src/backend/app.test.ts src/deployment.test.ts` from `apps/backend`.

- **Retired.** `curl -sS -X POST "$SITE/app/auth/getAuthMode" -d '{}'` is 200 with `minimumAppVersions` at 1.1.0 or later, and `curl -sS -X POST "$SITE/app/cards/trashCount" -d '{}'` is 404.

## Teak in Claude

User docs: [MCP → Connect your client](../../../../apps/docs/content/docs/%28developers%29/mcp.mdx#connect-your-client), [AI agents → Is there an Agent Skill?](../../../../apps/docs/content/docs/%28developers%29/ai-agents.mdx#is-there-an-agent-skill).

- `mcp-app-resource`, `mcp-app-tools`, `mcp-app-views`, `mcp-app-host`, `claude-plugin`, `demo-seed`

**Reach it:**

- Claude: Settings → Connectors → Teak (or a custom connector with the MCP URL). A cloud session can't drive Claude; use `scripts/mcp-app-host.ts`.
- ChatGPT and Codex: Teak in the plugin directory (`CHATGPT_PLUGIN_URL` in `apps/docs/lib/app-links.ts`). A cloud session can't drive either.
- Claude Code: `/plugin marketplace add praveenjuge/teak`, `/plugin install teak@teak`, then ask it to search Teak.
- MCP: `POST <apiOrigin>/mcp` with an API key ([api-cli-mcp](./backend.md#api-cli-and-mcp)).

**Proved by** `bunx e2e run src/journey/05-mcp.e2e.ts src/journey/20-raycast-claude.e2e.ts` from `e2e`.

*Driving it with curl, scripts/mcp-app-host.ts and the claude CLI.*

Mint a key (`bun .agents/skills/verify-teak/scripts/api-key.ts mint`); `SITE`, `H` and `E` as in [api-cli-mcp](./backend.md#api-cli-and-mcp).

- **Resource.** `resources/read` of `ui://teak/cards.html`: `text` equals the build of `apps/backend/mcp-app`, and `.result.contents[0]._meta.ui` has a domain that hashes `<WORKOS_RESOURCE_ORIGIN>/mcp` (`https://teakvault.com/mcp` when unset): the first 32 hex digits of its SHA-256.
- **Views.** `bun .agents/skills/verify-teak/scripts/mcp-app-host.ts $E verify-<run-id>` runs search, favorites, recent, get and create in light, dark and Japanese under the CSP, saves a picture of each and `mcp-app-report.json`, and exits 1 on any problem.
- **ChatGPT and Codex.** Run `bun run plugin:openai` and `unzip -t dist/openai/teak.zip`. With a throwaway `CODEX_HOME`: `codex plugin marketplace add "$PWD/dist/openai"`, `codex plugin add teak@teak-local`, then `codex plugin list -m teak-local` and `codex mcp list` (teak at the production URL). In a fresh chat, "Email my Teak library to my team." is declined before any card is read. The review flow is in [OpenAI directory](../../../runbooks/releases.md#chatgpt-and-codex).
- **Plugin.** `claude plugin validate ./plugins/teak && claude plugin validate .`. With `CLAUDE_CONFIG_DIR` a temporary folder: `claude plugin marketplace add ./`, `claude plugin install teak@teak`, `claude plugin list`. Then `claude -p "Search my Teak cards for design" --strict-mcp-config --mcp-config <file> --allowedTools mcp__teak__teak_v1_search_cards` with a config (mode 600, deleted after) for `$SITE/mcp` and the key: real titles come back.
- **Seed.** `bun run seed demo --api $SITE` lists what's missing; with `--apply` twice, the second says "Saved 0 cards". Permanently delete the new cards and folders after. `bun run seed showcase --refresh` on a seeded account moves the older set to Trash and puts the new one first (about two minutes). Proved by `bunx e2e run src/journey/23-seed-demo.e2e.ts src/journey/23-seed-showcase.e2e.ts` from `e2e`.

**Gotchas:**

- The card view's source is `apps/backend/mcp-app`; `bun run build:mcp-app` in `apps/backend` writes it to `assets/mcp-app/index.html`. `bun run deploy` and the local stack build it first; after a change, run it again and restart the stack.
- Link screenshots saved before 31 Oct 2026 can be unstyled: old data, not the view.
- The plugin's own server (`https://teakvault.com/mcp`) needs OAuth, which a cloud session can't complete; use the API-key config. The consent flow is checked by hand before directory submission ("Claude directory" in `.agents/runbooks/releases.md`).
- `scripts/mcp-app-host.ts` can't prove how Claude sizes or frames the view.

## Backend

User docs: [Architecture](../../../../apps/docs/content/docs/%28open-source%29/architecture.mdx).

The backend (`apps/backend/src/backend`) serves every account, on Teak and on the local stack: D1 `teak-global`, per-user UserVault Durable Objects, and its file and AI ops over the `CORE` self-binding. It answers at `/api` on the API host (`teakvault.com/api` in production).

- `backend-healthz`, `backend-public-healthz`, `backend-session`, `backend-local`, `backend-web`, `backend-writes`, `backend-keys`, `backend-deletion`, `backend-background`, `backend-new-accounts`, `backend-mcp`, `backend-edge-limits`, `backend-crons`, `backend-backups`, `backend-polar`, `backend-deployed`

**Reach it:**

- Local: `urls.apiOrigin`, which is `http://localhost:<backendWorker port>/api` (`bun run --cwd e2e e2e:stack` for the E2E stack).
- Deployed: `https://teakvault.com/api`, which Workers Builds deploys on pushes to `main`.

**Proved by** `bunx e2e run src/journey/18-teak-api.e2e.ts src/journey/19-api-edge.e2e.ts` from `e2e` (Health, Session, Edge limits).

*Driving it with curl and scripts/api-key.ts.*

```bash
E=.agents/.state/verify/<run-id> && mkdir -p "$E"
API="$(jq -r .urls.apiOrigin .agents/.state/stack.json)"
bun .agents/skills/verify-teak/scripts/api-key.ts session   # a 15-minute AuthKit session token for the stack's account
TOKEN="$(jq -r .accessToken .agents/.state/verify/session.json)"
redact() { sed -E 's/"(workosUserId|sessionId)":"[^"]+"/"\1":"<redacted>"/g'; }
```

Local D1: `.agents/.state/backend/<dev|e2e>/state/v3/d1/miniflare-D1DatabaseObject/<hash>.sqlite`; vaults: `…/state/v3/do/teak-backend-local-UserVault/` (owner in `__miniflare_do_name`). Read with `sqlite3 "file:<path>?immutable=1" "<sql>"`; it may miss the newest writes.

Steps:

- **Public health.** `curl -si "$API/healthz" | tee "$E/backend-public-healthz.txt"`: 200 `{"status":"ok","service":"teak-backend","version":"v1"}`.
- **App lists.** `curl -si "$API/client-lists/v1.json"`: 200 with an `ETag`, `cache-control: public, max-age=300` and `access-control-allow-origin: *`; again with `If-None-Match`: 304.
- **Web app and keys.** Make a folder and mint a key in the web app: the key lists the folder at `$API/v1/folders`; revoked, it answers 401 `INVALID_API_KEY`.
- **Deployed.** **Health** and the 401 **Session** cases on `https://teakvault.com/api`.
- **New accounts and background work.** On the E2E stack, from `e2e`: `E2E_TELEMETRY_DISABLED=1 bunx e2e run src/journey/01-signup.e2e.ts src/journey/15-background-work.e2e.ts src/journey/16-email-in.e2e.ts`. Then `users` in `teak-global` counts the account, and each vault's `workflow_dispatches` are `done` (an edit's older run `superseded`) with every `card_embeddings.hash` set.
- **Deletion.** Delete account: the key stops at once, the WorkOS user goes, the vault empties, the owner row keeps only ID and deletion date.
- **Backups.** `ADMIN="Authorization: Bearer teak-local-admin-token-0001"`, `U=<teakUserId>` (from `/v1/me`). `POST $API/internal/accounts/$U/backups`: 201 with `key` and `rows`. Change a title, then `POST …/backups/restore` with `{"key":"<key>"}`: the old title is back. Another account's key: 409 `REFUSED`. The 01:00 cron (**Crons**, with `"scheduled_time":1796605200000`) logs `[backup] unchanged since the last one`, or `[backup] stored` after an edit.
- **Crons.** `curl -sS -X POST "http://localhost:<backendWorker port>/cdn-cgi/local/explorer/api/local/scheduled?worker=teak-backend-local" -H 'content-type: application/json' -d '{"cron":"*/15 * * * *"}'`; with tasks due, the newest `sweep_runs` row in D1 has `done` equal to `enqueued`.
- **Saved-link sweep.** At 01, 07, 13 and 19 UTC each vault checks the 10 links unchecked the longest, saved over 30 days ago; the Worker logs `[sweep] saved links checked`. With `dead-links` seeded, move a dead row's `swept_at` and `checked_at` in `link_checks` back two days (Local Explorer) and tick again: `is:gone` lists its card. To run a round now, set `EVERY_6H` to `*/15 * * * *` in `sweeps.ts`, then restore it.

**Gotchas:**

- The dev stack keeps D1 and vaults in `.agents/.state/backend/dev`; the E2E stack starts empty.
- `core` calls the Worker's own `/__health` over the `CORE` self-binding; a `core` 503 is in `.agents/.state/stack.log`.
- `/internal` takes the local admin token only on local stacks; deployed it answers 404 outside an owner's restore.
- A local restore's re-embeds fail without a Workers AI login; the restore still completes.

## Card processing

User docs: [Architecture → How a saved card moves](../../../../apps/docs/content/docs/%28open-source%29/architecture.mdx#how-a-saved-card-moves), [Features → AI enrichment](../../../../apps/docs/content/docs/features.mdx#ai-enrichment).

- `processing-stages`, `processing-on-screen`, `ai-language`, `ai-unreachable-link`, `processing-run`, `link-fetch-gave-up`, `processing-files`, `link-low-detail-screenshot`, `processing-logs`, `processing-crons`

**Reach it:**

- Save a card anywhere; tags and summary appear within seconds.
- The run is internal: Local Explorer at `http://127.0.0.1:<backendWorker>/cdn-cgi/local/explorer`, its REST API at `/cdn-cgi/local/explorer/api` (root is the OpenAPI document).

**Proved by** `bunx e2e run src/journey/15-background-work.e2e.ts` from `e2e` (Save, Run, Second view).

*Driving it with the API and Local Explorer.*

Preconditions: a local stack (dev, or E2E via `bun run dev --stop` then `bun run --cwd e2e e2e:stack` until "E2E stack is up"; its AI is always fake). A key: `scripts/api-key.ts mint` ([api-cli-mcp](./backend.md#api-cli-and-mcp)) or, on E2E, `createApiAccount("verify")` from `e2e/src/helpers/app.ts`. `X=http://127.0.0.1:<backendWorker>/cdn-cgi/local/explorer/api`, `API=<apiOrigin>` from `bun run dev --status --json`.

- **Language.** `SELECT ai_language FROM cards WHERE id = '<cardId>'` in the vault file ([backend](./backend.md#backend)) says `en`; the API doesn't return it.
- **Unreachable link.** Save `https://example.com/verify-<run-id>-missing`: `linkPreview.status` `"error"`, no `aiSummary`, empty `aiTags`, metadata `completed`; "Archived copy" says "The page couldn't be reached".
- **Logs.** `POST $X/local/observability/query` with `{"sql":"SELECT level, message FROM logs WHERE level IN (?, ?) ORDER BY ts_ms DESC LIMIT 20","params":["error","warn"]}`; spans are in `spans` (`service`, `name`, `outcome`, `duration_ms`).
- **Files.** `curl "$X/r2/buckets/teak-local-files/objects"`: keys `users/<user key>/cards/…`.
- **Deleted files.** A signed file link answers 200 twice with one `ETag`; after deleting the card: 404. A replaced object answers its new `ETag`.
- **Crons.** `curl "$X/local/workers"` lists crons. The tick at `"scheduled_time":1796605200000` (a Monday 01:00 UTC; [backend](./backend.md#backend) **Crons**) also logs `[cron] pending uploads swept`.
- **Low-detail screenshots.** `https://blank.org/?teak-verify=<run-id>` and `http://info.cern.ch/?teak-verify=<run-id>`: text layout and no screenshot in the side panel; seeded links keep theirs.
- **Waking the link fetcher.** With no fetcher in `docker ps` (stop it, or wait 90 seconds after the last link), open the web app signed in: a `linkfetcher` container is running within a few seconds, before any link is saved. Opening `<web>/` signed out starts none.

**Gotchas:**

- `ai-language` needs real Workers AI (`bunx wrangler login`); save ja, es, de, ko, zh and fr notes by hand (90% is the bar), plus a Japanese-signage photo, a textless photo, a German PDF and a Spanish voice note.
- Old links keep URL-written summaries; prove `ai-unreachable-link` on a new link.
- Fake AI (`apps/backend/e2e/fakeAi.ts`): tags are the first words, summaries start "Saved note about"; text cards log `malformed_clef_response` (`decide-card-type`).
- At capacity Workers AI answers `AI_CAPACITY` (429) and the step retries, unreported to PostHog.
- The E2E stack lacks Browser Run, Vectorize and Containers; the dev stack has the first two after `bunx wrangler login`, Containers only on x86-64 Docker or `TEAK_DEV_CONTAINERS=1`.
- "Refresh details" skips `LINK_PAGE_CACHE`.
- An edit starts `card-<cardId>-2`; the old run is `terminated` or ends `{"mode":"skipped","reason":"superseded"}`. `errored` is a real failure (`result.error`).
- Explorer state is in `.agents/.state/backend/<dev|e2e>/state` (E2E wiped on restart). Never `DELETE` or `PATCH …/status` a run used as evidence.

## Save by email

User docs: [Features → Save by email](../../../../apps/docs/content/docs/features.mdx#save-by-email).

- `email-settings`, `email-note`, `email-link`, `email-attachments`, `email-refused`

**Reach it:**

- Settings → Integrations (`/settings/integrations`) → "Save by email"; search `#email`.

**Proved by** `bunx e2e run src/journey/16-email-in.e2e.ts` from `e2e` (Settings, Note, Attachments).

Preconditions: no seed makes the `email-in` and `email-attachments` packs ("Before driving" in [the skill](../SKILL.md#before-driving)): mail what a step needs through the backend's email handler (`POST <backendWorker origin>/cdn-cgi/local/email`), as `e2e/src/journey/16-email-in.e2e.ts` does, or report it unreachable.

- **Link.** `example.com/essays/slow-reading` has the note "Worth a read:".

**Gotchas:**

- Only the sign-in email is accepted (case-insensitive), not aliases or forwarders.
- Over the limits, mail is dropped silently.
- Email Routing takes up to 25 MiB, about 18 MB of attachments.
- The address comes from `inboundEmailDomain` in `apps/backend/src/email/inboundEmail.ts` (`in.teakvault.com` when unset).

## Self-hosting

User docs: [Self-hosting](../../../../apps/docs/content/docs/%28open-source%29/self-hosting.mdx).

- `self-host-plan`, `self-host-secrets`, `self-host-copy`, `self-host-boot`, `self-host-ai-gateway`, `self-host-billing-off`, `self-host-telemetry`

**Reach it:**

- `/docs/self-hosting#backend`: in `apps/backend`, copy `self-host/example.env` to `self-host/.env`, then `bun run deploy:self-host -- --with-secrets` (first) or `bun run deploy:self-host`.
- `/docs/self-hosting#billing-optional`: `BILLING_DISABLED=true` on the backend.
- `/docs/self-hosting#telemetry-optional`: `VITE_PUBLIC_POSTHOG_PROJECT_TOKEN`, `TEAK_ANALYTICS_ENABLED`.

*Driving it with Bash and Wrangler.*

Preconditions: from `apps/backend`, a throwaway `.env` with every key `self-host/example.env` marks required, `example.com` values and `FILES_BASE=https://files.example.com`, and a `.env.secrets` with each secret in `secrets.required` of `self-host/wrangler.jsonc` as `test`; delete them and `self-host/wrangler.deploy.jsonc` after. **(account)** steps need Workers Paid, `CLOUDFLARE_API_TOKEN` and Docker; report them not reached in cloud sessions.

Steps:

- **Missing `.env`.** `bun run deploy:self-host` exits 1 with "Missing apps/backend/self-host/.env. Copy self-host/example.env…".
- **Plan and flags.** `bun run deploy:self-host -- --dry-run --outdir <tmp> --containers-rollout=none` prints the `wrangler deploy` command with one `--var` per `.env` key and `--domain files.example.com`, and lists the bindings. `TYPO=1` exits 1 with "Unknown keys in self-host/.env: TYPO".
- **Secrets.** Without `--with-secrets`: "Not uploading self-host/.env.secrets; …". With it: `--secrets-file self-host/.env.secrets`.
- **Boot.** `bunx wrangler d1 migrations apply GLOBAL_DB --local --config self-host/wrangler.jsonc`, then `bunx wrangler dev --config self-host/wrangler.jsonc --local --port 8799 --enable-containers=false --var FILES_BASE:http://localhost:8799 --var API_PUBLIC_HOST:localhost`, plus a `--var` for each required secret and key. `curl localhost:8799/api/v1/healthz`: 200 with `global`, `vault` and `core` ok.
- **Web telemetry, build.** In `apps/web`, `env -u POSTHOG_CLI_API_KEY VITE_PUBLIC_POSTHOG_PROJECT_TOKEN=phc_selfhosted_example TEAK_ANALYTICS_ENABLED=true bunx vite build`: `.cloudflare/output` holds the token; without `TEAK_ANALYTICS_ENABLED` it doesn't.
- **Billing off (local stack).** Add `"BILLING_DISABLED": "true"` to `vars` in `.agents/.state/backend/dev/wrangler.json`: no "Plan" in nav or palette, badge "Pro", `/settings/plan` lands on `/settings`, `/v1/me` has `plan` `"pro"` and `cardLimit` `null`. Remove it after.
- **(account) First deploy.** After creating the guide's queues and Vectorize index, `bun run deploy:self-host -- --with-secrets` provisions the bucket and KV; a second deploy provisions nothing.
- **(account) Gateway.** Save a link on a deployment using this Worker: AI Gateway `default` lists requests for its tags and summary, with no prompt or reply body.
- **Covered by unit tests.** The deletion project: `packages/shared/__tests__/telemetry/posthog.test.ts` and `scripts/repo/teak-posthog-token.test.ts`.

**Gotchas:**

- Without `--with-secrets` the first deploy fails: a Worker that doesn't exist can't take `wrangler secret put`.
- A gateway other than `default` must exist before the deploy.
