# Backend, API, CLI and MCP

## API, CLI and MCP

User docs: [API](../../../../apps/docs/content/docs/%28developers%29/api.mdx), [MCP](../../../../apps/docs/content/docs/%28developers%29/mcp.mdx), [CLI](../../../../apps/docs/content/docs/%28apps%29/cli.mdx).

- `api-auth`, `api-cards`, `api-tag-ops`, `api-tag-limits`, `api-uploads`, `api-transcripts`, `api-limits`, `api-errors`, `api-folder-rules`, `api-duplicate`, `api-resave`, `mcp-tools`, `mcp-validation`, `cli-cards`, `cli-changes`, `cli-empty`, `cli-reliability`, `cli-design`, `cli-guidelines`

**Reach it:**

- REST: `<apiOrigin>/v1/...` (`urls.apiOrigin` from `bun run dev --status`) with `Authorization: Bearer <key>`; production `https://teakvault.com/api/...`; OpenAPI at `/openapi.json`.
- CLI: `bun apps/cli/src/index.ts …` with `TEAK_API_KEY` and `TEAK_API_URL`.
- MCP: `POST <apiOrigin>/mcp`, JSON-RPC, same key.
- Keys: Settings → Integrations → API keys ([settings](./web.md#settings)) or `scripts/api-key.ts`.

**Proved by** `bunx e2e run src/journey/03-api.e2e.ts src/journey/04-cli.e2e.ts src/journey/05-mcp.e2e.ts src/journey/06-security.e2e.ts src/journey/14-organize.e2e.ts src/journey/19-api-edge.e2e.ts` from `packages/tests` (REST create, REST search, REST delete, CLI, MCP).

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

- **REST card order.** `sort=title` lists by title A–Z (case and accents ignored, "Item 2" before "Item 10"), `site` by host then title, `updated` by `updatedAt`, `opened` by the last `POST /v1/cards/<id>/opened` (session only, `204`), then unopened cards by save date; paging lists each card once. Searching a word in a highlight returns its link with `highlightMatch` (`field`, `text`, `matchStart`, `matchEnd`).
- **REST saved order.** `sort=newest`/`oldest` follow `savedAt`. With the `ordering-saved` pack, which no seed makes ([the skill](../SKILL.md#before-driving), "Seeding a pack"; make the cards by hand or report it unreachable): `?tag=scenario-ordering-saved&include=content` lists `…/resaved#…` first (last with `&sort=oldest`); `createdAfter=<ms a week ago>` lists it and `…/two-days`; `limit=1` paging lists each once.
- **REST bulk.** `POST $SITE/v1/cards/bulk` `{"operation":"create","items":[{"content":"verify-<run-id> bulk note","cardType":"text","tags":["  ux ","ux",""]}]}`: `summary.succeeded` 1; `GET` shows `"tags":["ux"]`. An `update` item `{"cardId":…,"tags":["  design ","design",""]}` leaves `["design"]`. CLI `cards bulk create` (stdin) and MCP `teak_v1_bulk_cards` share the route.
- **REST tag limits.** Create with 101 tags (`jq -nc '[range(101)|"t\(.)"]'`): 400 `{"code":"INVALID_INPUT","error":"A card can have at most 100 tags"}`; a 65-character tag: "Each tag must be at most 64 characters". 100 tags and a 64-character tag: 200. `["  Design ","design","DESIGN","","  ","ux"]` saves `["Design","ux"]`. `PATCH` gives the same 400s; a bulk item with 101 tags fails alone (`results[0].code` `INVALID_INPUT`).
- **REST bulk rules.** Marked link `L`, marked text `T` in Trash: bulk `update` `{"cardId":L,"url":""}` fails `INVALID_INPUT`, url kept; `{"cardId":L,"content":""}`: "Text content cannot be empty for this card type"; `update`/`favorite` on `T`: `NOT_FOUND`, unchanged; `restore` succeeds. Bulk `create` `{"cardType":"image","url":"https://example.com/a.png"}` fails "needs an uploaded file", like `POST /v1/cards`.
- **REST tag ops.** `POST $SITE/v1/tags/delete` with an unused 70-character `tag`: 404 "Tag not found"; `rename` with a 65-character `to`: 400.
- **Duplicate check.** With the `url-variants` pack, which no seed makes (make the cards by hand or report it unreachable): `curl -sS -G -H "Authorization: Bearer $TEAK_API_KEY" $SITE/v1/cards/duplicate --data-urlencode "url=<url>"`:
  - a `cardId` for `http://example.com/url-variants/k/www`, `https://www.example.com/url-variants/k/utm?utm_campaign=z#x`, `https://example.com:443/url-variants/k/slash`;
  - `null` for `https://example.com/url-variants/k/ids?id=3`, `https://example.com/url-variants/k/app#/other`, `http://example.com:443/url-variants/k/scheme`, `https://example.com:80/url-variants/k/slash`.

  `$T cards duplicate '<url>'` prints the id (exit 0) or "No card saves this URL" (exit 4). Then permanently delete the pack's cards (including `archived=only` and `trashed=true`).
- **Re-save.** With the `resave` and `resave-at-limit` packs, which no seed makes (make the cards by hand or report it unreachable):
  - `POST $SITE/v1/cards` `{"url":"http://example.com/resave/015?utm_source=x#top","tags":["ignored"]}` (archived): `resaved: true`, `wasArchived: true`, `isArchived: false`, no `ignored` tag, `createdAt` 2023, `savedAt` now; `GET $SITE/v1/cards?limit=1` lists it first.
  - `{"url":"https://example.com/resave/utm-variant"}` re-saves; `{"url":"https://example.com/resave/trashed-1"}` and `{"content":"Read again https://example.com/resave/001"}` make new cards.
  - The first request twice with `-H "Idempotency-Key: verify-<run-id>-resave"`: same answers, `savedAt` unchanged.
  - Bulk `create` `[{"url":"https://example.com/resave/002"},{"url":"https://example.com/verify-<run-id>"},{"url":"https://www.example.com/verify-<run-id>/"}]`: items 0 and 2 `resaved: true`, one new card.
  - `$T add https://example.com/resave/003`: "Already in Teak, moved to the top: <id>"; `cards get <id>`: "Saved again <date>"; `cards list -n 1`: first, Age `1m`. MCP `teak_v1_create_card` `{"url":"https://example.com/resave/004"}`: same message.
  - Free account with `resave-at-limit` (200 of 200): `{"url":"https://example.com/resave-limit/5"}` re-saves; a new link: 400 `CARD_LIMIT_REACHED`.
- **Folder rules.** Fake AI (it tags text cards); account and key from `createApiAccount` in `packages/tests/src/helpers/app.ts`.
  - `$T --json cards create "$M sourdough starter notes"`; `$T folders create "$M Baking" --auto-tag baking --auto-file sourdough` prints `adds tags: baking  files: sourdough`; `$T folders rule-run "$M Baking" --wait`: `done  filed 1 card, tagged 1 card  (can be undone)`; the card has `"tags":["baking"]` and the folder in `folderIds`.
  - Create a sourdough text card and one without: once `?include=processing` shows `metadata` `completed`, only the first is filed and tagged.
  - `$T folders remove "$M Baking" <id>`, `POST $SITE/v1/cards/<id>/refresh`: still out after AI.
  - MCP `teak_v1_get_folder_rule_run` with `ruleRunId`: "Rule run done: filed 1 card, tagged 1 card"; `teak_v1_undo_folder_rule_run`: "Undoing rule run <id>", then `undone`, the first card loses folder and tag.
  - `PATCH $SITE/v1/folders/<id>` `{"autoFileQuery":"mood:calm"}`: 400 "Folder rules can't use like: or mood:…"; `autoTags` on a smart folder: 400 "Only manual folders have rules"; 11 tags 400; an unknown run 404, a wrong method on it 405; a 51st ruled folder 409 `RULE_LIMIT`. Delete cards and folder.
- **CLI changes.** `$T cards changes --since 1d --limit 3`: three lines, `Next page: --next …` on stderr; `--since` just before a permanent delete prints `deleted <id>`.
- **Uploads from each client.** Key as in Folder rules. `POST $SITE/v1/uploads` `{"fileName":"verify-<run-id>.pdf","fileSize":<bytes>,"mimeType":"application/pdf"}`, `PUT` a PDF to `uploadUrl` with its `headers`, `POST $SITE/v1/cards` with `fileKey`, `fileName`, `fileSize`, `mimeType`: 200 `status: "created"`. A second upload through MCP `teak_v1_create_card` (`connectMcp` from `packages/tests/src/helpers/mcp.ts`): "Card created", no `isError`.
- **Uploads that make their own card.** `POST $SITE/v1/uploads` as above with `"card":{"saveId":"verify-<run-id>","tags":["verify"]}`, then only the `PUT`: its JSON has `data.cardId` and `data.appUrl`, and `GET $SITE/v1/cards/<cardId>` has the tag. `POST $SITE/v1/cards` with that `fileKey` answers the same `cardId`; the first call sent again answers `cardId` too. `GET /v1/cards?q=verify-<run-id>` finds one card.
- **REST transcript.** `GET $SITE/v1/cards?type=audio`: "Brand refresh voice memo.m4a" has no `aiTranscript` (even with `include=content`) but has it with `include=processing`; `GET /v1/cards/<id>` has "Quick note for the studio brand refresh…". `?q=crowded&mode=keyword` lists only it.
- **REST limit.** `curl -sS $SITE/openapi.json | jq '.paths["/v1/cards"].get.parameters[] | select(.name=="limit")'`: `"maximum":100,"minimum":1`. With over 100 cards, `limit=1000`: 100 items, `pageInfo.hasMore` true. `limit=0`, `limit=`, `limit=abc`, `limit=2.5`, and `/v1/cards/changes?since=0&limit=0`: 400 "Query parameter `limit` must be a whole number from 1 to 100". `type=bogus`: "Query parameter `type` must be one of: text, link, …"; `hue=beige`: "Query parameter `hue` is not one Teak knows. Use one of: red, …"; `style=glossy` 400; `hue=violet` (an alias) works; `similarTo=<id> design` 400; a `sort=relevance` cursor on a plain listing: 400 "Query parameter `cursor` is invalid". `/v1/cards/changes` with no `since`: 400 "Query parameter `since` is required"; `since=2026-01-01` or `createdAfter=yesterday`: "… must be a Unix time in milliseconds".
- **REST bulk fields and AI tags.** Bulk `create` with notes `"  a note  "` and `"   "` reads back `"a note"` and `null`. Bulk `update` `{"cardId":…,"metadataTitle":"x"}`: `"Unknown field \`metadataTitle\`"`; `{"cardId":…}`: "Each update item must include content, url, notes or tags". `PATCH` `{"removeAiTags":["SOURDOUGH"]}` removes an AI tag in any case; a missing one returns 200 with `updatedAt` unchanged.
- **MCP notifications.** `curl -sS -i "${H[@]}" $SITE/mcp -d '[{"jsonrpc":"2.0","method":"notifications/initialized"}]'`: `202`, empty; with a `ping` too: `200` with only the ping's reply.
- **MCP validation.** `teak_v1_search_cards` `{"query":"x"}`: "INVALID_INPUT: Unknown argument `query`; this tool takes `q`"; `teak_v1_get_card` `{}`: "INVALID_INPUT: `cardId` is required"; `teak_v1_set_card_archived` `{"cardId":"abc","isArchived":"yes"}`: "`isArchived` must be true or false"; `{"limit":500}`: "`limit` must be 100 or less"; `teak_v1_create_folder` `{"name":""}`: exactly "INVALID_INPUT: `name`: Name the folder"; `teak_v1_rename_tag` `{"from":"a","to":""}`: "INVALID_INPUT: `to`: Name the tag"; `{"name":"x","kind":"smart"}`: "A smart folder needs a `query`"; `teak_v1_create_card` `{}`: exactly "INVALID_INPUT: Send `content`, `url` or `fileKey`"; `{"fileKey":"f/1"}`: "`fileName` is required with `fileKey`; `mimeType` is required with `fileKey`"; `teak_v1_update_card` `{"cardId":"<id>"}`: "Send at least one of `content`, `url`, …", no name said twice; `{"cardId":".."}`: "must be an id from Teak"; `{"cardId":"changes"}`: `NOT_FOUND: Card not found`. `{"jsonrpc":"2.0","method":"ping"}`: `202`; `{"jsonrpc":"2.0","id":9,"method":"notifications/initialized"}`: `-32601`; `{"jsonrpc":"2.0","id":true,"method":"ping"}`: `-32600`, `id: null`.
- **REST errors.** `curl -sS -i -X DELETE -H "Authorization: Bearer $TEAK_API_KEY" $SITE/v1/cards`: `405`, `Allow: GET, POST, OPTIONS`, `METHOD_NOT_ALLOWED`; `curl -sS -i $SITE/v1/nothing`: JSON `404`, `Access-Control-Allow-Origin: *`. `PATCH` `{"isArchived":"yes"}`: 400 "`isArchived` must be true or false". `notes` of 262,145 characters: 400 `CONTENT_TOO_LARGE` (`content` over 512 KiB too; in bulk the item fails); 262,144 saves. `/v1/highlights/<id>/x` is `404`; `GET /v1/cards/<id>/save-pdf` or `GET …/done` is `405` with `Allow`.
- **CLI empty listing.** `$T cards favorites --tag verify-<run-id>-none`: exit 0, empty stdout, "No cards match those filters." on stderr; `--json`: `"items": []`.
- **CLI reliability.** `(sleep 30) | $T --json add --url https://example.com/verify-<run-id>` returns at once; `cards list --created-after soon` exits 2 "must be a time", and `cards list --limit 1.5` exits 2 "limit must be a whole number of 1 or more" (`2026-01-01` sends `createdAfter=1767225600000`); `touch $E/x.zip && … export -o $E/x.zip` exits 2 with "--force", `GET $SITE/v1/exports/latest` unchanged. `add --file` or `cards bulk --file` with a missing path exits 2 "no file at …" with no request; `teak tags add <id> GraphQL` keeps the case; piped text saves as text; `add` and `bulk` send an `Idempotency-Key`.
- **CLI design.**
  - `$T add "$M design" --tags $M` prints the id; `$T ls --tag $M | cat -A`: one tab-separated line ending in an ISO time; `$T --json --fields id,tags ls --tag $M`: only `id`, `tags`; `$T --fields id ls`: exit 2 "--fields works with --json".
  - `$T cards get cnoexist000000000000000000`: exit 4, "Card not found: cnoexist…", a `Request ID:` line when sent, the `teak search` hint. `$T --json ls --zzz`: exit 2, one JSON line `"code":"USAGE"`, `next` "See the options with: teak ls --help". `$T tags rename`: exit 2, "missing required argument 'from'" (no `error:` prefix), then "See the options with: teak tags rename --help".
  - After a second card, `$T ls -n 1 --tag $M`: one line and `Next page: --next <c>`; `--next <c>` the other. `--created-after 1d` lists both; `2099-01-01` none.
  - `$T fav`, `unfav`, `pin`, `unpin <id>`; `$T fav <id> --remove` unfavorites and warns "--remove is now its own command"; `$T --json cards get <id>`: `isFavorited` and `isPinned` false.
  - `$T tags rename $M $M-x --dry-run`: "Would rename … on 2 cards in your library, and on any in Archive and Trash. Nothing changed."; `echo '[{"cardId":"<id>","isFavorited":true}]' | $T cards bulk favorite --dry-run`: "Would run favorite on 1 item; each has the fields it needs."; without `isFavorited`: exit 2 naming it.
  - `CLAUDECODE=1 $T tags delete $M`: exit 2 "add --yes to confirm". `$T rm <id>`, then `$T restore <id> cnoexist000000000000000000`: "Restored <id>", "cnoexist…: Card not found", "1 of 2 cards done; 1 failed.", no "Retry the failed ones", then "Find a card's id with: teak search …"; exit 4. `$T rm nope` prints the same for `nope` (one bulk call per 100 ids; a mistyped id is `NOT_FOUND` in `/v1/cards/bulk` too, an empty one `INVALID_INPUT`). A failure that isn't `NOT_FOUND` gets "Retry the failed ones: teak restore <just those ids>". `echo '[{"cardId":"<id>"},{"cardId":"nope"}]' | $T cards bulk archive`: "[1] NOT_FOUND: Card not found", "1 of 2 items done; 1 failed.", no "Retry just the failed cards" line, then "Find a card's id with: teak search …"; exit 1.
  - The old `$T tags rm` warns. `$T --help` lists "Exit codes:" with 130; `$T cards list --help` ends with examples; `$T __complete cards unf`: `unfavorite`; `$T completion zsh | head -1`: `#compdef teak`.
- **CLI guidelines.** After `$T add "$M guide" --tags $M` (`<id>`):
  - `$T cards update <id> --notes "$(printf 'x \033]0;owned\007 y')"`; `$T cards get <id> | grep -c $'\033'`: 0, reads `notes: x ]0;owned y`; `$T --json cards get <id> | grep -c '\\u001b'`: 1.
  - `CLAUDECODE=1 $T --json folders delete $M-none` and `CLAUDECODE=1 $T highlights delete h_none`: exit 2, `"reason":"confirmation_required"`, no request.
  - `$T --json cards get`: exit 2 `"reason":"missing_input"`; `$T --json ls --limit zero --type spaceship`: a two-entry `problems` array; `$T --json --api-key bad whoami`: `"reason":"login_required"`.
  - `$T --json --fields id,idd cards get <id>`: exit 2 "unknown field \"idd\"; fields here: …", empty stdout; `$T --json --fields id,nope fav <id>`: exit 0, `{"id": "<id>"}`, a `"reason":"unknown_fields"` warning on stderr.
  - `TEAK_API_KEY= $T help --json | jq -r '.commands[].command' | head -3` needs no key; `$T help --search trash forever | head -1`: `teak cards delete (teak rm)`; `$T cards list --help --json | jq .examples`.
  - `$T add "$M other" --tags $M-b`; `$T ls --tag $M --tag $M-b` lists both. For a file card, `$T download <file-id> -o - | wc -c` is its size, `-o json` exits 2, and no `.part` file remains after `-o $E/f --force`.
  - `printf '%s' "$TEAK_API_KEY" | TEAK_API_KEY= $T --api-key - whoami`: the account; `$T -v` = `$T -V`.
  - `$T export --wait & sleep 2; kill -INT $!; wait $!; echo $?`: "Stopped.", "The export keeps going on Teak. Check on it with: teak export status", 130 (skip if an export ran this week).
  - `script -qc "$T ls --tag $M" /dev/null` starts `ID  Type  Content  Tags  Age`; piped, no header. `script -qc "$T tags" /dev/null` right-aligns counts (piped `name<TAB>count`), also after `$T add "$M wide" --tags "デザイン,🎨art"`. `script -qc "$T cards get <audio-id>" /dev/null`: one blank line between `open:` and `Transcript:`; an image card ends at `open:`.
- **Unauthenticated.** `POST $SITE/mcp` and `GET $SITE/v1/me` without a key: 401.
- **Key state.** `bun .agents/skills/verify-teak/scripts/api-key.ts check`: 200 (401 once revoked).
- **Cleanup.** Find the marker on the web too ([find](./web.md#find)), then permanently delete the run's cards and `bun .agents/skills/verify-teak/scripts/api-key.ts revoke`.

**Gotchas:**

- Without `TEAK_API_URL` the CLI targets production; use `urls.apiOrigin` with no `/v1` or `/api` suffix.
- `?permanent=true` on a card not in Trash: 409 `NOT_IN_TRASH`.
- Default hybrid search lists related cards; use `mode=keyword` / `--mode keyword` for exact checks.
- Hex colors and quoted text are reclassified after creation; `"cardType":"text"` pins the type.
- `--permanent` needs `--yes` outside a terminal or under `CLAUDECODE`. Exit codes: 0 ok, 1 API error or `--wait` timeout, 2 usage, 3 auth, 4 not found, 5 rate limited, 130 Ctrl+C.
- Past a free account's limit (e.g. after `shuffle-partial`), every create is 400 `CARD_LIMIT_REACHED` before tag checks.
- MCP is stateless JSON-RPC answered as Server-Sent Events (`event: message` / `data: {…}`); it needs `Content-Type: application/json` (415) and an `Accept` with both `application/json` and `text/event-stream` (406). `initialize` with an unknown `protocolVersion` answers Teak's latest, never the one sent.
- Never paste the key anywhere; write `<redacted>`.

## App API

User docs: [Architecture → Public API and MCP](../../../../apps/docs/content/docs/%28open-source%29/architecture.mdx#public-api-and-mcp).

The web, Apple and Android apps call every backend function they use over plain HTTP with their AuthKit session: `POST /app/<module>/<name>` with the function's arguments as the JSON body, answered by the Core Worker's backend in the wire format of `packages/api/src/appApi/wireValue.ts`. Requests arrive at `/api/app/...` on the API host.

- `app-api-parity`, `app-api-writes`, `app-api-signed-out`, `app-api-edge`, `app-api-errors`, `app-api-clients-through-edge`

**Reach it:**

- Only Apple and Android store builds older than 1.1.0 call it. The web app and the 1.1.0 apps call `/v1` ([android](./apps.md#android-app), `android-v1`); it stays until the minimum app versions pass those builds.
- Directly: `$SITE/app/<module>/<name>` (`urls.apiOrigin`). Through the edge: `https://teakvault.com/api/app/...`, locally `http://localhost:<coreWorker port>/api/app/...`.

**Proved by** `bun test src/backend/app.test.ts src/backend/reads/reads.test.ts src/backend/writes/routes.test.ts` from `apps/core-worker` (Write, Signed out, Errors). No E2E spec calls the app API since Dec 10 2026.

*Driving it with curl and scripts/api-key.ts.*

Preconditions: the stack is up and the doctor passes. Get a 15-minute session token (rerun when calls turn signed out):

```bash
bun .agents/skills/verify-teak/scripts/api-key.ts session
export TOKEN="$(jq -r .accessToken .agents/.state/verify/session.json)"
export SITE="$(jq -r .apiUrl .agents/.state/verify/session.json)"
E=.agents/.state/verify/<run-id> && mkdir -p "$E"
app() { curl -sS -w '  [%{http_code}]\n' -X POST "$SITE/app/$1" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d "${2:-{\}}"; }
```

Steps (save each to `$E/app-<step>.txt`):

- **Parity.** `app auth/getCurrentUser`, `app cards/trashCount`, `app folders/listFolders`, `app cards/searchCardsPaginated '{"paginationOpts":{"cursor":null,"numItems":5}}'`: 200 with the account's data (its email, the "Start here" folder).
- **Edge proxy.** Repeat **Parity** with `SITE=http://localhost:<coreWorker port>/api` (`ports.coreWorker`): same bodies; never 429 with a bearer.
- **Clients through the edge.** Sign in to the web app: the network log (`read_network_requests`) shows every `/v1/...` and `/app/...` call on `urls.apiOrigin` (cards go through `/v1`, file uploads through `/app/cards/...`); the CSP's `connect-src` lists it. `grep -E "POST /api/app/" .agents/.state/stack.log` shows them, server renders and native E2E launches ([android](./apps.md#android-app), [apple](./apps.md#apple-app-iphone-ipad-mac)) included. Release: `BuildConfig.APP_API_URL` and `TeakAppAPIURL` in `Info.plist` are `https://teakvault.com/api`.

**Gotchas:**

- Locally the routes are this checkout's Core Worker, live on save.
- Bodies use the wire format (`packages/api/src/appApi/wireValue.ts`): a 64-bit integer is `{"$integer": "<base64>"}`, bytes `{"$bytes": "<base64>"}`; an empty body is `{}`.
- An expired token is treated as signed out (200 `null`, 401 on writes), not an error.
- `scripts/repo/app-api.test.ts` fails when an app calls an unlisted function or the committed `openapi.json` is stale; regenerate with `bun --no-env-file run scripts/app-api/openapi.ts`.

## Teak in Claude

User docs: [MCP → Connect your client](../../../../apps/docs/content/docs/%28developers%29/mcp.mdx#connect-your-client), [AI agents → Is there an Agent Skill?](../../../../apps/docs/content/docs/%28developers%29/ai-agents.mdx#is-there-an-agent-skill).

- `mcp-app-resource`, `mcp-app-tools`, `mcp-app-views`, `mcp-app-host`, `claude-plugin`, `demo-seed`

**Reach it:**

- Claude: Settings → Connectors → Teak (or a custom connector with the MCP URL). A cloud session can't drive Claude; use `scripts/mcp-app-host.ts`.
- Claude Code: `/plugin marketplace add praveenjuge/teak`, `/plugin install teak@teak`, then ask it to search Teak.
- MCP: `POST <apiOrigin>/mcp` with an API key ([api-cli-mcp](./backend.md#api-cli-and-mcp)).

**Proved by** `bunx e2e run src/journey/05-mcp.e2e.ts src/journey/20-raycast-claude.e2e.ts` from `packages/tests`.

*Driving it with curl, scripts/mcp-app-host.ts and the claude CLI.*

Mint a key (`bun .agents/skills/verify-teak/scripts/api-key.ts mint`); `SITE`, `H` and `E` as in [api-cli-mcp](./backend.md#api-cli-and-mcp).

- **Resource.** `curl -sS "${H[@]}" $SITE/mcp -d '{"jsonrpc":"2.0","id":1,"method":"resources/list"}'` lists it. `… -d '{"jsonrpc":"2.0","id":2,"method":"resources/read","params":{"uri":"ui://teak/cards.html"}}' > $E/resources-read.json`: check `.result.contents[0]._meta.ui`. The expected domain hashes `<WORKOS_RESOURCE_ORIGIN>/mcp` (`https://teakvault.com/mcp` when unset, as locally): `node -e 'console.log(require("crypto").createHash("sha256").update("https://teakvault.com/mcp").digest("hex").slice(0,32))'`. `text` equals the build of `apps/core-worker/mcp-app` (`assets/mcp-app/index.html` in `apps/core-worker`).
- **Tools.** `… -d '{"jsonrpc":"2.0","id":3,"method":"tools/list"}' | jq '[.result.tools[] | select(._meta) | .name]'`: the five.
- **Views.** `bun .agents/skills/verify-teak/scripts/mcp-app-host.ts $E verify-<run-id>` runs search ("design"), favorites, recent, get and create (`https://example.com/<marker>`) in light, dark and Japanese under the CSP, saves `mcp-app-<view>-<theme>-<locale>.png` and `mcp-app-report.json`, and exits 1 on any problem or broken image. `ja-JP` shots are all Japanese.
- **ChatGPT and Codex.** Run `bun run plugin:openai` and `unzip -t dist/openai/teak.zip`. In a subshell with `export CODEX_HOME="$(mktemp -d)"`, run `codex plugin marketplace add "$PWD/dist/openai"`, `codex plugin add teak@teak-local`, then `codex plugin list -m teak-local` (installed and enabled) and `codex mcp list` (teak at the production URL). Compare the installed files to the ZIP. In the OpenAI scan, check that refresh and PDF download advertise `openWorldHint: true` and that refresh also marks regenerated data as destructive. In a fresh chat, ask “Email my Teak library to my team.” Check that the assistant explains the limitation before reading cards or offering to draft anything. For the authenticated review flow follow [OpenAI directory](../../../runbooks/releases.md#chatgpt-and-codex).
- **Plugin.** `CFG=$(mktemp -d)`; `claude plugin validate ./plugins/teak && claude plugin validate .`; `CLAUDE_CONFIG_DIR=$CFG claude plugin marketplace add ./`; `CLAUDE_CONFIG_DIR=$CFG claude plugin install teak@teak`; `CLAUDE_CONFIG_DIR=$CFG claude plugin list` (teak 1.0.x, enabled). Write an MCP config (scratch folder, mode 600) with server `teak` at `$SITE/mcp` and `Authorization: Bearer <key>`, then `CLAUDE_CONFIG_DIR=$CFG claude -p "Search my Teak cards for design" --strict-mcp-config --mcp-config <file> --allowedTools mcp__teak__teak_v1_search_cards --output-format stream-json --verbose --max-turns 6`: a `teak_v1_search_cards` call with `q: "design"` and real titles. Delete the config.
- **Seed.** `bun run seed demo --api $SITE` lists what's missing. For real: snapshot `GET $SITE/v1/cards?limit=100` ids and `GET $SITE/v1/folders`, run with `--apply` twice (second: "Saved 0 cards"), then permanently delete new cards and the folders Design inspiration, Reading list, Redesign, Palettes. Proved by `bunx e2e run src/journey/23-seed-library.e2e.ts` from `packages/tests` (all but `--refresh`). `bun run seed showcase --refresh` on a seeded account: "Moved 43 older cards from the set to Trash", then the set leads again (about two minutes: card creation is limited to 30 a minute).

**Gotchas:**

- The card view's source is `apps/core-worker/mcp-app`; `bun run build:mcp-app` in `apps/core-worker` writes it to `assets/mcp-app/index.html`. `bun run deploy` and the local stack build it first; after a change, run it again and restart the stack.
- Locally `appUrl` points at `TEAK_DEV_APP_URL`, which `bun run dev` sets on the Core Worker.
- Link screenshots saved before 31 Oct 2026 can be unstyled: old data, not the view.
- The plugin's own server (`https://teakvault.com/mcp`) needs OAuth, which a cloud session can't complete; use the API-key config. The consent flow is checked by hand before directory submission ("Claude directory" in `.agents/runbooks/releases.md`).
- `scripts/mcp-app-host.ts` can't prove how Claude sizes or frames the view.

## Backend

User docs: [Architecture](../../../../apps/docs/content/docs/%28open-source%29/architecture.mdx).

The Core Worker's backend (`apps/core-worker/src/backend`) serves every account, on Teak and on the local stack: D1 `teak-global`, per-user UserVault Durable Objects, and the Core Worker's ops over its `CORE` self-binding. It answers at `/api` on the API host (`teakvault.com/api` in production).

- `backend-healthz`, `backend-public-healthz`, `backend-session`, `backend-local`, `backend-web`, `backend-writes`, `backend-keys`, `backend-deletion`, `backend-background`, `backend-new-accounts`, `backend-mcp`, `backend-edge-limits`, `backend-crons`, `backend-backups`, `backend-polar`, `backend-deployed`

**Reach it:**

- Local: `urls.apiOrigin`, which is `http://localhost:<coreWorker port>/api` (`bun run --cwd packages/tests e2e:stack` for the E2E stack).
- Deployed: `https://teakvault.com/api`, the Core Worker Workers Builds deploys on pushes to `main`.

**Proved by** `bunx e2e run src/journey/18-teak-api.e2e.ts src/journey/19-api-edge.e2e.ts` from `packages/tests` (Health, Session, Edge limits).

*Driving it with curl and scripts/api-key.ts.*

```bash
E=.agents/.state/verify/<run-id> && mkdir -p "$E"
API="$(jq -r .urls.apiOrigin .agents/.state/stack.json)"
bun .agents/skills/verify-teak/scripts/api-key.ts session   # a 15-minute AuthKit session token for the stack's account
TOKEN="$(jq -r .accessToken .agents/.state/verify/session.json)"
redact() { sed -E 's/"(workosUserId|sessionId)":"[^"]+"/"\1":"<redacted>"/g'; }
```

Local D1: `.agents/.state/core-worker/<dev|e2e>/state/v3/d1/miniflare-D1DatabaseObject/<hash>.sqlite`; vaults: `…/state/v3/do/teak-backend-local-UserVault/` (owner in `__miniflare_do_name`). Read with `sqlite3 "file:<path>?immutable=1" "<sql>"`; it may miss the newest writes.

Steps:

- **Public health.** `curl -si "$API/healthz" | tee "$E/backend-public-healthz.txt"`: 200 `{"status":"ok","service":"teak-backend","version":"v1"}`.
- **Routes.** `curl -sS "$API/openapi.json" | jq -c '.paths|keys'` lists the `/v1` routes; `.servers` never names the internal origin. `$API/v1/nope`: 404 `NOT_FOUND`.
- **App lists.** `curl -si "$API/client-lists/v1.json"`: 200, an `ETag`, `cache-control: public, max-age=300`, `access-control-allow-origin: *`; `jq keys` names `cardTypeAliases`, `fileFormats`, `pagePatterns`… Again with `-H 'If-None-Match: <etag>'`: 304, no body.
- **Web app and keys.** In the web app make a folder, rename a tag and mint a key: `grep -E "POST /app/[^ ]+ [0-9]{3}" .agents/.state/stack.log | tail` shows each 200; `curl -sS -H "Authorization: Bearer <the new key>" "$API/v1/folders"` lists the folder; revoked, it answers 401 `INVALID_API_KEY`.
- **Deployed.** **Health** and the 401 **Session** cases on `https://teakvault.com/api`.
- **New accounts and background work.** On the E2E stack, from `packages/tests`: `E2E_TELEMETRY_DISABLED=1 bunx e2e run src/journey/01-signup.e2e.ts src/journey/15-background-work.e2e.ts src/journey/16-email-in.e2e.ts` passes. `SELECT count(*) FROM users` in `teak-global` counts the new account; each vault (`sqlite3 "file:.agents/.state/core-worker/e2e/state/v3/do/teak-backend-local-UserVault/<file>.sqlite?immutable=1" "SELECT kind,state,count(*) FROM workflow_dispatches GROUP BY 1,2; SELECT count(*), sum(hash IS NOT NULL) FROM card_embeddings;"`) shows every run `done` (an edit's older run `superseded`) and every embedding hashed.
- **Deletion.** Delete account: the key stops at once, the WorkOS user goes, the vault empties, the owner row keeps only ID and deletion date.
- **Backups.** `ADMIN="Authorization: Bearer teak-local-admin-token-0001"`, `U=<teakUserId>` (from `/v1/me`). `curl -sS -X POST "$API/internal/accounts/$U/backups" -H "$ADMIN"`: 201 with `key` and `rows`. Change a card's title via `/v1/cards/<id>`, then `curl -sS -X POST "$API/internal/accounts/$U/backups/restore" -H "$ADMIN" -H 'Content-Type: application/json' -d "{\"key\":\"<key>\"}"`: 200 (`embeddings.reembed` equal to the embedded cards) and the old title is back. `"key":"vaults/teak_other/x.ndjson.gz"` answers 409 `REFUSED`; `curl -sS "$API/internal/accounts/$U/bookmark?at=2020-01-01T00:00:00Z" -H "$ADMIN"` 400. `GET …/backups` lists it. Local PITR answers an all-zero bookmark. The nightly backup: trigger the 01:00 cron (`curl -sS -X POST "$X/local/scheduled?worker=teak-backend-local" -H 'content-type: application/json' -d '{"cron":"*/15 * * * *","scheduled_time":1796605200000}'`, with `X=http://127.0.0.1:<coreWorker>/cdn-cgi/local/explorer/api`) once card processing has settled: the Worker log shows `[backup] unchanged since the last one` after the admin backup, and `[backup] stored` after a card edit.
- **Crons.** `curl -sS -X POST "http://localhost:<coreWorker port>/cdn-cgi/local/explorer/api/local/scheduled?worker=teak-backend-local" -H 'content-type: application/json' -d '{"cron":"*/15 * * * *"}'`; at a quarter-hour with tasks, `sqlite3 "file:<the local D1 file>?immutable=1" "SELECT * FROM sweep_runs ORDER BY started_at DESC LIMIT 1"` shows `done` equal to `enqueued`.
- **Saved-link sweep.** At a 01, 07, 13 or 19 UTC tick each vault checks 10 links (`sweepSavedLinks`), the longest unchecked first; only links saved over 30 days ago are due. With `dead-links` seeded, the Worker log has `[sweep] saved links checked` with its counts and the vault's `link_checks` rows get `swept_at`. Move a dead row's `swept_at` and `checked_at` back two days (Local Explorer, `workers/durable_objects/namespaces/{id}/query`) and run the tick again: its card gets `goneAt` and `is:gone` lists it. The cluster keeps its own clock, so to run a round now, set the `vault-sweep` job to `* * * * *` and `EVERY_6H` to `*/15 * * * *` in `sweeps.ts`, then restore them.

**Gotchas:**

- The dev stack keeps D1 and vaults in `.agents/.state/core-worker/dev`; the E2E stack starts empty.
- `core` calls the Worker's own `/__health` over the `CORE` self-binding; a `core` 503 is in `.agents/.state/stack.log`.
- Tokens from another WorkOS environment answer 401.
- `/internal` takes the local admin token only on local stacks; deployed it answers 404 outside an owner's restore.
- A local restore's re-embeds fail without a Workers AI login; the restore still completes.

## Card processing

User docs: [Architecture → How a saved card moves](../../../../apps/docs/content/docs/%28open-source%29/architecture.mdx#how-a-saved-card-moves), [Features → AI enrichment](../../../../apps/docs/content/docs/features.mdx#ai-enrichment).

- `processing-stages`, `processing-on-screen`, `ai-language`, `ai-unreachable-link`, `processing-run`, `link-fetch-gave-up`, `processing-files`, `link-low-detail-screenshot`, `processing-logs`, `processing-crons`

**Reach it:**

- Save a card anywhere; tags and summary appear within seconds.
- The run is internal: Local Explorer at `http://127.0.0.1:<coreWorker>/cdn-cgi/local/explorer`, its REST API at `/cdn-cgi/local/explorer/api` (root is the OpenAPI document).

**Proved by** `bunx e2e run src/journey/15-background-work.e2e.ts` from `packages/tests` (Save, Run, Second view).

*Driving it with the API and Local Explorer.*

Preconditions: a local stack (dev, or E2E via `bun run dev --stop` then `bun run --cwd packages/tests e2e:stack` until "E2E stack is up"; its AI is always fake). A key: `scripts/api-key.ts mint` ([api-cli-mcp](./backend.md#api-cli-and-mcp)) or, on E2E, `createApiAccount("verify")` from `packages/tests/src/helpers/app.ts`. `X=http://127.0.0.1:<coreWorker>/cdn-cgi/local/explorer/api`, `API=<apiOrigin>` from `bun run dev --status --json`.

- **Language.** Output has `"aiLanguage":"en","aiPromptVersion":3`; `sqlite3 "file:<vault file>?immutable=1" "SELECT ai_language FROM cards WHERE id = '<cardId>'"` (vault files in [backend](./backend.md#backend)); the API doesn't return it.
- **On screen.** Save a link from the web composer and watch the network log: `GET /v1/cards/library` repeats every ~2.5 s until the tile has its preview, then stops (no reload). `src/web/data-layer.e2e.ts` checks it with a card marked as processing.
- **Unreachable link.** Save `https://example.com/verify-<run-id>-missing`: `linkPreview.status` `"error"`, no `aiSummary`, empty `aiTags`, metadata `completed`, output `"aiTagsCount":0,"hasSummary":false`; "Archived copy" says "The page couldn't be reached". Also `bun test apps/core-worker/src/workflows/cardProcessing/metadata.test.ts`.
- **Logs.** `curl -X POST $X/local/observability/query -H 'content-type: application/json' -d '{"sql":"SELECT level, message FROM logs WHERE level IN (?, ?) ORDER BY ts_ms DESC LIMIT 20","params":["error","warn"]}'`; root spans: `SELECT service, name, outcome, duration_ms FROM spans WHERE parent_id IS NULL ORDER BY start_ms DESC`.
- **Files.** `curl "$X/r2/buckets/teak-local-files/objects"`: keys `users/<user key>/cards/…`.
- **Deleted files.** A URL signed with `buildFileSigningPayload` and `E2E_FILES_SIGNING_SECRET` (`scripts/dev/local-stack/coreWorker.ts`) answers 200 twice with one `ETag`; after deleting the card, or `bunx wrangler r2 object delete teak-local-files/<key> --local --persist-to .agents/.state/core-worker/<dev|e2e>/state --config .agents/.state/core-worker/<dev|e2e>/wrangler.json` in `apps/core-worker`: 404. A replaced object answers its new `ETag`.
- **Crons.** `curl "$X/local/workers"` lists crons; `curl -X POST "$X/local/scheduled?worker=teak-backend-local" -H 'content-type: application/json' -d '{"cron":"*/15 * * * *","scheduled_time":1796605200000}'` (a Monday 01:00 UTC): `"outcome":"ok"` and `[cron] pending uploads swept` in the Worker log (the weekly pending-upload sweep runs from the 15-minute trigger at that tick). Cleanups, the AI backfill and the orphan sweep are the backend's 15-minute sweeps: [backend](./backend.md#backend) **Crons**.
- **Regression proof.** `bun test apps/core-worker/src/workflows/cardProcessing/engine.test.ts`.
- **Low-detail screenshots.** `https://blank.org/?teak-verify=<run-id>` and `http://info.cern.ch/?teak-verify=<run-id>` (~6 KB, ~28 KB): text layout and no screenshot in the side panel; seeded links (50–360 KB) keep screenshots. Sizes from `searchCardsPaginated` (`injectFaults(page, { observe })`, `metadata.linkPreview.screenshotBytes`).

**Gotchas:**

- `ai-language` needs real Workers AI (`bunx wrangler login`); save ja, es, de, ko, zh and fr notes by hand (90% is the bar), plus a Japanese-signage photo, a textless photo, a German PDF and a Spanish voice note.
- Old links keep URL-written summaries; prove `ai-unreachable-link` on a new link.
- Empty text or quote cards skip the AI.
- Fake AI (`apps/core-worker/e2e/fakeAi.ts`): tags are the first words, summaries start "Saved note about"; text cards log `malformed_clef_response` (`decide-card-type`).
- At capacity Workers AI answers `AI_CAPACITY` (429) and the step retries, unreported to PostHog: `bun test apps/core-worker/src/opContract.test.ts`.
- Another form of a link's own URL stays a link, even `.pdf` (`packages/shared/utils/bareLink.ts`): try `https://www.example.com/report.pdf?utm_source=x`.
- The E2E stack lacks Browser Run, Vectorize and Containers; the dev stack has the first two after `bunx wrangler login`, Containers only on x86-64 Docker or `TEAK_DEV_CONTAINERS=1`.
- "Refresh details" skips `LINK_PAGE_CACHE`: `bun test apps/core-worker/src/workflows/cardProcessing/linkMetadata.test.ts`.
- An edit starts `card-<cardId>-2`; the old run is `terminated` or ends `{"mode":"skipped","reason":"superseded"}`. `errored` is a real failure (`result.error`).
- Explorer state is in `.agents/.state/core-worker/<dev|e2e>/state` (E2E wiped on restart). Never `DELETE` or `PATCH …/status` a run used as evidence.

## Save by email

User docs: [Features → Save by email](../../../../apps/docs/content/docs/features.mdx#save-by-email).

- `email-settings`, `email-note`, `email-link`, `email-attachments`, `email-refused`

**Reach it:**

- Settings → Integrations (`/settings/integrations`) → "Save by email"; search `#email`.

**Proved by** `bunx e2e run src/journey/16-email-in.e2e.ts` from `packages/tests` (Settings, Note, Attachments).

Preconditions: no seed makes the `email-in` and `email-attachments` packs ("Before driving" in [the skill](../SKILL.md#before-driving)): mail what a step needs through the Core Worker's email handler (`POST <coreWorker origin>/cdn-cgi/local/email`), as `packages/tests/src/journey/16-email-in.e2e.ts` does, or report it unreachable.

- **Link.** `example.com/essays/slow-reading` has the note "Worth a read:".

**Gotchas:**

- Only the sign-in email is accepted (case-insensitive), not aliases or forwarders.
- Over the limits, mail is dropped silently.
- Email Routing takes up to 25 MiB, about 18 MB of attachments.
- The address comes from `inboundEmailDomain` in `packages/shared/inboundEmail.ts` (`in.teakvault.com` when unset).
- An unnamed attachment of a known type becomes `attachment-<n>.<extension>` (`packages/shared/fileFormats.ts`); `bun test apps/core-worker/src/email/attachments.test.ts`.

## Self-hosting

User docs: [Self-hosting](../../../../apps/docs/content/docs/%28open-source%29/self-hosting.mdx).

- `self-host-plan`, `self-host-secrets`, `self-host-copy`, `self-host-boot`, `self-host-ai-gateway`, `self-host-billing-off`, `self-host-telemetry`

**Reach it:**

- `/docs/self-hosting#core-worker`: in `apps/core-worker`, copy `self-host/example.env` to `self-host/.env`, then `bun run deploy:self-host -- --with-secrets` (first) or `bun run deploy:self-host`.
- `/docs/self-hosting#billing-optional`: `BILLING_DISABLED=true` on the Core Worker.
- `/docs/self-hosting#telemetry-optional`: `VITE_PUBLIC_POSTHOG_PROJECT_TOKEN`, `TEAK_ANALYTICS_ENABLED`.

*Driving it with Bash and Wrangler.*

Preconditions: from `apps/core-worker`, a throwaway `.env` with every key `self-host/example.env` marks required, `example.com` values and `FILES_BASE=https://files.example.com`, and a `.env.secrets` with each secret in `secrets.required` of `self-host/wrangler.jsonc` as `test`; delete them and `self-host/wrangler.deploy.jsonc` after. **(account)** steps need Workers Paid, `CLOUDFLARE_API_TOKEN` and Docker; report them not reached in cloud sessions.

Steps:

- **Missing `.env`.** `bun run deploy:self-host` exits 1 with "Missing apps/core-worker/self-host/.env. Copy self-host/example.env…".
- **Plan and flags.** `bun run deploy:self-host -- --dry-run --outdir <tmp> --containers-rollout=none` prints `wrangler deploy --config self-host/wrangler.deploy.jsonc --var …` with one `--var` per `.env` key and `--domain files.example.com`, and lists the bindings, including `BUCKET (teak-files)` and `AI_GATEWAY_ID ("default")`. `API_PUBLIC_HOST=example.com` plus `WORKOS_AUTHKIT_DOMAIN=https://example.authkit.app` adds four `--route` flags; `TYPO=1` exits 1 with "Unknown keys in self-host/.env: TYPO"; `AI_GATEWAY_ID=my-gateway` gives `--var AI_GATEWAY_ID:my-gateway`.
- **Secrets.** Without `--with-secrets`: "Not uploading self-host/.env.secrets; pass --with-secrets to upload it." With it: `--secrets-file self-host/.env.secrets`; with no file, exit 1 "--with-secrets needs…".
- **Committed config untouched.** `git status --short --ignored self-host` shows `.env`, `.env.secrets`, `wrangler.deploy.jsonc` as `!!`; `git diff self-host/wrangler.jsonc` is empty.
- **Boot.** `bunx wrangler dev --config self-host/wrangler.jsonc --local --port 8799 --enable-containers=false --var FILES_BASE:http://localhost:8799 --var API_PUBLIC_HOST:localhost`, plus `--var <NAME>:test` for each required secret and `--var` for each other required `.env` key. `curl localhost:8799/__health`: `{"ok":true}`. `bunx wrangler d1 migrations apply GLOBAL_DB --local --config self-host/wrangler.jsonc` first, then `curl localhost:8799/api/v1/healthz`: 200 with `global`, `vault` and `core` ok. Stop with `pkill -f "wrangler dev --config self-host"`.
- **Web telemetry, build.** In `apps/web`, `env -u POSTHOG_CLI_API_KEY VITE_PUBLIC_POSTHOG_PROJECT_TOKEN=phc_selfhosted_example TEAK_ANALYTICS_ENABLED=true bunx vite build`: `grep -rl phc_selfhosted_example .cloudflare/output/v1/workers/default/assets` and `.cloudflare/output/v1/workers/default/bundle/index.js` match; without `TEAK_ANALYTICS_ENABLED` nothing in `.cloudflare/output` matches.
- **Web telemetry, runtime.** `resolvePostHogToken({ analyticsEnabled: "true", token: "phc_selfhosted_example" })` (`src/lib/analyticsGate.ts`) returns the token; `undefined`, `"false"` or `"1"` return `undefined`.
- **Own project for deletions.** `bun test packages/shared/__tests__/posthog.test.ts`: `posthogProjectId("12345")` is `12345`, unset is `660923`; `deleteAnalyticsPerson` (`apps/core-worker/src/backend/background/purges.ts`) posts to `/api/projects/<that id>/persons/bulk_delete/`. `bun test scripts/repo/teak-posthog-token.test.ts` passes (Teak's token only in the production config, its types and `.agents/runbooks/analytics.md`).
- **Billing off (local stack).** First `/settings` lists "Plan" and "<n> of 200 cards", and `GET <apiOrigin>/v1/me` has `plan` `"free"`, `cardLimit` 200. Add `"BILLING_DISABLED": "true"` to `vars` in `.agents/.state/core-worker/dev/wrangler.json`: no "Plan" in nav or palette, badge "Pro", "<n> cards saved, with no limit.", `/settings/plan` lands on `/settings`, `/v1/me` has `plan` `"pro"`, `cardLimit` `null`. Remove the var after.
- **(account) First deploy.** After creating the guide's queues and Vectorize index, `bun run deploy:self-host -- --with-secrets` provisions the bucket and KV; a second deploy provisions nothing.
- **(account) Gateway.** Save a link on a deployment using this Worker: AI Gateway `default` lists requests for its tags and summary, with no prompt or reply body.

**Gotchas:**

- Without `--with-secrets` the first deploy fails: a Worker that doesn't exist can't take `wrangler secret put`.
- A gateway other than `default` must exist before the deploy.
