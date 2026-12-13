# API, CLI and MCP

Every programmatic surface: the REST API, the CLI, the MCP server and Teak in Claude, plus the old app API kept for older store builds.

## API, CLI and MCP

User docs: [API](../../../../apps/docs/content/docs/%28developers%29/api.mdx), [MCP](../../../../apps/docs/content/docs/%28developers%29/mcp.mdx), [CLI](../../../../apps/docs/content/docs/%28apps%29/cli.mdx).

Each id's expected results are in the steps named here.

- `api-auth` (**Unauthenticated**, **Key state**); `api-cards` (**REST create**, **REST search**, **REST delete**, **REST bulk**, **REST bulk rules**, **REST bulk fields and AI tags**); `api-tag-ops` (**REST tag ops**; existing tags up to 256 characters, new names 64); `api-tag-limits` (**REST tag limits**); `api-uploads`, `api-transcripts`, `api-limits`, `api-errors`, `api-folder-rules` (**Uploads from each client**, **REST transcript**, **REST limit**, **REST errors**, **Folder rules**).
- `api-duplicate` (**Duplicate check**; also `teak_v1_check_duplicate_url` and the extension's badge): ignores scheme, leading `www.`, host case, default port, one trailing slash, fragment, `utm_*`, `fbclid`, `gclid`; counts other parameters and order, path case, `#/` or `#!` routes, other ports. Archived matches, Trash doesn't; newest wins; keyless (`/l/`) cards match only exactly.
- `api-resave` (**Re-save**): the existing card returns with `resaved: true`, out of Archive, sent tags and notes ignored; every card (and an export's `cards.json`) has `savedAt`.
- `mcp-tools`, `mcp-validation` (**MCP**, **MCP notifications**, **MCP validation**): `content` is a one-line summary ("1 card") then JSON equal to `structuredContent`; list and search return `content` regardless of `include`.
- `cli-cards`, `cli-changes`, `cli-empty`, `cli-reliability`, `cli-design`, `cli-guidelines` (**CLI**, **CLI changes**, **CLI empty listing**, **CLI reliability**, **CLI design**, **CLI guidelines**; the [CLI guidelines](https://vercel.com/design/cli)). `AI_AGENT`, `CI` and `CLAUDECODE` never prompt; `--all` stops at 10,000; `todo` undoes `done`; the update notice shows only at a terminal (`TEAK_NO_UPDATE_CHECK=1` off).

**Reach it:**

- REST: `<apiOrigin>/v1/...` (`urls.apiOrigin` from `bun run dev --status`) with `Authorization: Bearer <key>`; production `https://teakvault.com/api/...`; OpenAPI at `/openapi.json`.
- CLI: `bun apps/cli/src/index.ts …` with `TEAK_API_KEY` and `TEAK_API_URL`.
- MCP: `POST <apiOrigin>/mcp`, JSON-RPC, same key.
- Keys: Settings → Integrations → API keys ([settings](./account.md#settings)) or `scripts/api-key.ts`.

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
- **REST saved order.** `sort=newest`/`oldest` follow `savedAt`. With the `ordering-saved` pack, which no seed makes ([README](./README.md), "Seeding a pack"; make the cards by hand or report it unreachable): `?tag=scenario-ordering-saved&include=content` lists `…/resaved#…` first (last with `&sort=oldest`); `createdAfter=<ms a week ago>` lists it and `…/two-days`; `limit=1` paging lists each once.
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
- **REST transcript.** `GET $SITE/v1/cards?type=audio`: "Brand refresh voice memo.m4a" has no `aiTranscript` (even with `include=content`) but has it with `include=processing`; `GET /v1/cards/<id>` has "Quick note for the studio brand refresh…". `?q=crowded&mode=keyword` lists only it.
- **REST limit.** `curl -sS $SITE/openapi.json | jq '.paths["/v1/cards"].get.parameters[] | select(.name=="limit")'`: `"maximum":100,"minimum":1`. With over 100 cards, `limit=1000`: 100 items, `pageInfo.hasMore` true. `limit=0`, `limit=`, `limit=abc`, `limit=2.5`, and `/v1/cards/changes?since=0&limit=0`: 400 "Query parameter `limit` must be a whole number from 1 to 100". `type=bogus`: "Query parameter `type` must be one of: text, link, …"; `hue=beige`: "Query parameter `hue` is not one Teak knows. Use one of: red, …"; `style=glossy` 400; `hue=violet` (an alias) works; `similarTo=<id> design` 400; a `sort=relevance` cursor on a plain listing: 400 "Query parameter `cursor` is invalid".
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
  - `CLAUDECODE=1 $T tags delete $M`: exit 2 "add --yes to confirm". `$T restore <id> cnoexist000000000000000000`: the id, "1 of 2 cards done; 1 failed.", "Retry the failed ones: teak restore cnoexist…" (one bulk call per 100 ids; malformed `INVALID_INPUT` exit 1, missing `NOT_FOUND` exit 4).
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
- **Cleanup.** Find the marker on the web too ([find](./library.md#find)), then permanently delete the run's cards and `bun .agents/skills/verify-teak/scripts/api-key.ts revoke`.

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

- `app-api-parity` (**Parity**): every route in `APP_API_ROUTES` (`packages/api/src/appApi/contract.ts`) answers as it did for pre-1.1.0 store builds.
- `app-api-writes` (**Write**), `app-api-signed-out` (**Signed out**), `app-api-edge` (**Edge proxy**: a bearer skips edge rate limits).
- `app-api-errors` (**Errors**; also a bad cursor 400 `INVALID_CURSOR`, a `RATE_LIMITED` error 429 with `Retry-After`).
- `app-api-clients-through-edge`: the web app (browser and server-side loads) and native release builds call only `https://teakvault.com/api` (`VITE_PUBLIC_API_URL`, `TEAK_APP_API_URL`, `APP_API_URL`), the CSP allows it. Locally the web app calls the Core Worker's `/api` (`VITE_PUBLIC_API_URL` = `urls.apiOrigin`) and native E2E launches the Core Worker (`http://localhost:<coreWorker port>/api`). Native Debug builds take theirs from the same build settings.

**Reach it:**

- Only Apple and Android store builds older than 1.1.0 call it. The web app and the 1.1.0 apps call `/v1` ([android](./native-apps.md#android-app), `android-v1`); it stays until the minimum app versions pass those builds.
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
- **Clients through the edge.** Sign in to the web app: the network log (`read_network_requests`) shows every `/v1/...` and `/app/...` call on `urls.apiOrigin` (cards go through `/v1`, file uploads through `/app/cards/...`); the CSP's `connect-src` lists it. `grep -E "POST /api/app/" .agents/.state/stack.log` shows them, server renders and native E2E launches ([android](./native-apps.md#android-app), [apple](./native-apps.md#apple-app-iphone-ipad-mac)) included. Release: `BuildConfig.APP_API_URL` and `TeakAppAPIURL` in `Info.plist` are `https://teakvault.com/api`.

**Gotchas:**

- Locally the routes are this checkout's Core Worker, live on save.
- Bodies use the wire format (`packages/api/src/appApi/wireValue.ts`): a 64-bit integer is `{"$integer": "<base64>"}`, bytes `{"$bytes": "<base64>"}`; an empty body is `{}`.
- An expired token is treated as signed out (200 `null`, 401 on writes), not an error.
- `scripts/repo/app-api.test.ts` fails when an app calls an unlisted function or the committed `openapi.json` is stale; regenerate with `bun --no-env-file run scripts/app-api/openapi.ts`.

## Teak in Claude

User docs: [MCP → Connect your client](../../../../apps/docs/content/docs/%28developers%29/mcp.mdx#connect-your-client), [AI agents → Is there an Agent Skill?](../../../../apps/docs/content/docs/%28developers%29/ai-agents.mdx#is-there-an-agent-skill).

- `mcp-app-resource`: `resources/list` has one resource, `ui://teak/cards.html` (`text/html;profile=mcp-app`). `resources/read` returns its HTML with `_meta.ui`: `csp.resourceDomains` only the deployment's files origin (`https://files.teakvault.com` in production, the local Core Worker on a stack), `connectDomains` empty, `prefersBorder: true`, and `domain` the first 32 hex characters of the MCP URL's SHA-256 plus `.claudemcpcontent.com`. Any other `uri`: `-32602` (invalid params), naming the `uri`.
- `mcp-app-tools` (**Tools**): exactly `teak_v1_search_cards`, `teak_v1_list_cards`, `teak_v1_list_favorite_cards`, `teak_v1_get_card`, `teak_v1_create_card` carry `_meta.ui.resourceUri` (and `ui/resourceUri`).
- `mcp-app-views`: "Results for “<q>”" with a count, "Favorites", "Recent cards", one card (image, summary, notes, tags, "Open in Teak", "Visit source"), and "Saved to Teak" (or "Already in Teak, moved to the top"). Notes and quotes show plain text without a repeated title; palettes their colors; untitled cards their type or site. A click or "Open in Teak" sends `ui/open-link` with the card's `appUrl`.
- `mcp-app-host`: follows the host's theme and language (the eight; `pt-PT` → Portuguese (Brazil), `zh-CN` → Simplified Chinese, others → English) and reports its height.
- `claude-plugin` (**Plugin**), `demo-seed` (**Seed**: `bun run seed demo --apply` adds ~45 cards, six images, three folders, a smart folder and favorites; `bun run seed showcase --apply` the screenshot library).

**Reach it:**

- Claude: Settings → Connectors → Teak (or a custom connector with the MCP URL). A cloud session can't drive Claude; use `scripts/mcp-app-host.ts`.
- Claude Code: `/plugin marketplace add praveenjuge/teak`, `/plugin install teak@teak`, `/teak:search <words>`.
- MCP: `POST <apiOrigin>/mcp` with an API key ([api-cli-mcp](./api-cli-mcp.md#api-cli-and-mcp)).

**Proved by** `bunx e2e run src/journey/05-mcp.e2e.ts src/journey/20-raycast-claude.e2e.ts` from `packages/tests`.

*Driving it with curl, scripts/mcp-app-host.ts and the claude CLI.*

Mint a key (`bun .agents/skills/verify-teak/scripts/api-key.ts mint`); `SITE`, `H` and `E` as in [api-cli-mcp](./api-cli-mcp.md#api-cli-and-mcp).

- **Resource.** `curl -sS "${H[@]}" $SITE/mcp -d '{"jsonrpc":"2.0","id":1,"method":"resources/list"}'` lists it. `… -d '{"jsonrpc":"2.0","id":2,"method":"resources/read","params":{"uri":"ui://teak/cards.html"}}' > $E/resources-read.json`: check `.result.contents[0]._meta.ui`. The expected domain hashes `<WORKOS_RESOURCE_ORIGIN>/mcp` (`https://teakvault.com/mcp` when unset, as locally): `node -e 'console.log(require("crypto").createHash("sha256").update("https://teakvault.com/mcp").digest("hex").slice(0,32))'`. `text` equals the build of `apps/core-worker/mcp-app` (`assets/mcp-app/index.html` in `apps/core-worker`).
- **Tools.** `… -d '{"jsonrpc":"2.0","id":3,"method":"tools/list"}' | jq '[.result.tools[] | select(._meta) | .name]'`: the five.
- **Views.** `bun .agents/skills/verify-teak/scripts/mcp-app-host.ts $E verify-<run-id>` runs search ("design"), favorites, recent, get and create (`https://example.com/<marker>`) in light, dark and Japanese under the CSP, saves `mcp-app-<view>-<theme>-<locale>.png` and `mcp-app-report.json`, and exits 1 on any problem or broken image. `ja-JP` shots are all Japanese.
- **Plugin.** `CFG=$(mktemp -d)`; `claude plugin validate ./plugins/teak && claude plugin validate .`; `CLAUDE_CONFIG_DIR=$CFG claude plugin marketplace add ./`; `CLAUDE_CONFIG_DIR=$CFG claude plugin install teak@teak`; `CLAUDE_CONFIG_DIR=$CFG claude plugin list` (teak 1.0.x, enabled). Write an MCP config (scratch folder, mode 600) with server `teak` at `$SITE/mcp` and `Authorization: Bearer <key>`, then `CLAUDE_CONFIG_DIR=$CFG claude -p "/teak:search design" --strict-mcp-config --mcp-config <file> --allowedTools mcp__teak__teak_v1_search_cards --output-format stream-json --verbose --max-turns 6`: a `teak_v1_search_cards` call with `q: "design"` and real titles. Delete the config.
- **Seed.** `bun run seed demo --api $SITE` lists what's missing. For real: snapshot `GET $SITE/v1/cards?limit=100` ids and `GET $SITE/v1/folders`, run with `--apply` twice (second: "Saved 0 cards"), then permanently delete new cards and the folders Design inspiration, Reading list, Redesign, Palettes. Proved by `bunx e2e run src/journey/23-seed-library.e2e.ts` from `packages/tests` (all but `--refresh`). `bun run seed showcase --refresh` on a seeded account: "Moved 43 older cards from the set to Trash", then the set leads again (about two minutes: card creation is limited to 30 a minute).

**Gotchas:**

- The card view's source is `apps/core-worker/mcp-app`; `bun run build:mcp-app` in `apps/core-worker` writes it to `assets/mcp-app/index.html`. `bun run deploy` and the local stack build it first; after a change, run it again and restart the stack.
- Locally `appUrl` points at `TEAK_DEV_APP_URL`, which `bun run dev` sets on the Core Worker.
- Link screenshots saved before 31 Oct 2026 can be unstyled: old data, not the view.
- The plugin's own server (`https://teakvault.com/mcp`) needs OAuth, which a cloud session can't complete; use the API-key config. The consent flow is checked by hand before directory submission (`.agents/runbooks/claude-directory.md`).
- `scripts/mcp-app-host.ts` can't prove how Claude sizes or frames the view.
