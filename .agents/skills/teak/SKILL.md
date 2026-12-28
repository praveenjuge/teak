---
name: teak
description: Use when an agent needs to save, search, retrieve, update, tag, favorite, pin, archive, organize into folders, delete, restore, export, or sync Teak cards through the Teak CLI, public API, MCP server, or TypeScript SDK.
---

# Teak Agent Skill

Teak is a personal library of saved links, files, notes, quotes and palettes, called cards.

## Choose an interface

- **CLI**: local agent work, scripts and one-off automation.
- **MCP**: when the agent can call MCP tools directly.
- **API**: HTTP clients and non-TypeScript services.
- **SDK**: typed helpers for Node.js or TypeScript apps.

## Install and sign in

```bash
npm install -g teak-cli
teak login         # browser OAuth
teak auth status
teak whoami        # email, plan, card usage
```

For CI, servers or headless agents, use an API key:

```bash
export TEAK_API_KEY="teakapi_..."
```

Never print, store or commit keys or tokens. On an authentication error, ask the user to run `teak login` or provide a key securely.

## CLI

```bash
teak add "Interesting design note" --tags design,research
teak add --url https://example.com --tags reference
teak add --file ./screenshot.png --notes "Homepage inspiration" --tags design
```

Text is detected as a link, quote or palette, like the web composer; `--type text` keeps it a plain note.

```bash
teak search 'site:github.com tag:design "design system"' --limit 10
teak ls --type image --hue blue --date "last month"
teak cards get <card-id>
teak content <card-id>                  # a document's text or a transcript
teak content <card-id> --kind article   # a link's article as Markdown
teak cards duplicate https://example.com
teak download <card-id> -o ./original.png
```

Search qualifiers: `tag:design` (or `#design`), `type:link`, `is:fav`, `is:pinned`, `is:archived`, `is:gone` (its page is gone from the web), `site:github.com`, `folder:"Reading list"`, `"quoted phrases"`. Sort `newest` (default), `oldest` or `shuffle`.

```bash
teak cards update <card-id> --title "Homepage ideas"
teak cards update <palette-id> --add-color "#2A9D8F" --remove-color "#F1FAEE"
teak cards update <note-id> --check "Oat milk" --uncheck "Lemons"
teak tags add <card-id> approved
teak tags remove <card-id> draft  # also removes tags Teak added
teak fav <card-id>                # unfav
teak pin <card-id>                # top of the library, up to 12; unpin
teak cards pins order <id> <id>   # every pinned id, in the new order
teak done <card-id>               # todo
teak archive <card-id>            # unarchive
teak refresh <card-id>            # redo summary, tags and link preview
teak rm <card-id>                 # to Trash; teak trash, teak restore <card-id>
```

Folders and tags:

```bash
teak folders create "Reading list" --color blue
teak folders create "Design links" --query 'tag:design type:link'   # smart folder
teak folders add "Reading list" <card-id> <card-id>
teak folders delete "Reading list" --yes   # cards are kept
teak tags rename inspo inspiration --wait  # every card, Trash and Archive too
teak tags merge ux design
teak tags delete draft --dry-run           # counts only
```

Smart folders show cards matching their search and refuse hand-added cards. Tag operations run in the background; `teak tags status <operationId>` reports progress.

Highlights are passages of a link's prepared article: `teak highlights list <card-id>`, `teak highlights add <card-id> "a passage" --note "why"`, `teak highlights note <highlight-id> "new note"` (`--clear` removes it), `teak highlights delete <highlight-id> --yes`.

Up to 100 cards at once from JSON: `teak cards bulk archive --file items.json` (`--dry-run` first; `create`, `update`, `favorite`, `delete`, `restore`, `archive`, `unarchive`, `addTags`, `removeTags`). Export a ZIP (once every 7 days): `teak export -o teak-backup.zip`.

For automation use `--json`:

```bash
teak --json --fields id,url cards list --tag design
teak --json cards changes --since 1d --limit 50   # also 2026-01-01 or milliseconds
```

Errors go to stderr as one JSON line: `code`, `reason` (stable, such as `confirmation_required`, `login_required`, `not_found`), `message` and `next` (what to run instead). Exit codes: 0 ok, 1 failed or `--wait` timed out, 2 usage, 3 not signed in, 4 not found, 5 rate limited, 130 stopped. Page with `--next <cursor>` from `pageInfo.nextCursor`. `teak help --json` lists every command; `teak help --search "<words>"` finds one.

The CLI never prompts in an agent's shell, so irreversible deletes (`rm --permanent`, `tags delete`, `folders delete`, `highlights delete`) need `--yes`. Confirm intent before deleting unless the user asked for cleanup, and use `teak rm --permanent --yes` only when they asked for a permanent delete.

## Public API

Base URL `https://teakvault.com/api`, with `Authorization: Bearer <OAuth access token or teakapi_ API key>`. `GET /v1` describes the API; full reference at https://teakvault.com/docs/api.

```text
GET    /v1/me                         plan and card usage
GET    /v1/cards                      q, type, tag, favorited, trashed, archived, folder, style, hue, hex, createdAfter, createdBefore, date (words, with timeZone), sort, shuffleSeed, include
POST   /v1/cards
GET    /v1/cards/duplicate?url=       check before saving a link
GET    /v1/cards/:cardId              also /content, /highlights
PATCH  /v1/cards/:cardId              content, url, notes, tags, metadataTitle, removeAiTags, addColors, removeColors, tasks, isArchived
PATCH  /v1/cards/:cardId/favorite
POST   /v1/cards/:cardId/refresh      also /restore
DELETE /v1/cards/:cardId              to Trash; ?permanent=true skips it
POST   /v1/cards/bulk                 up to 100, the CLI's bulk actions
GET    /v1/cards/changes
POST   /v1/uploads                    with `card: {}`, the PUT itself makes the card and answers data.cardId
GET    /v1/tags                       POST /v1/tags/rename, /merge, /delete return an operation
GET    /v1/tags/operations/:operationId
GET    /v1/folders                    POST, GET/PATCH/DELETE /:folderId (cards kept), POST/DELETE /:folderId/cards
POST   /v1/cards/:cardId/highlights   { quote, note?, prefix?, suffix? }
PATCH  /v1/highlights/:highlightId    { note } (null clears); DELETE removes it
POST   /v1/exports                    GET /v1/exports/latest for progress and the download URL
```

Send an `Idempotency-Key` header on retryable creates:

```bash
curl https://teakvault.com/api/v1/cards \
  -H "Authorization: Bearer $TEAK_API_KEY" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: unique-workflow-step-id" \
  -d '{"content":"Saved by an agent","tags":["agent"]}'
```

Uploads: create an upload, PUT the bytes to its `uploadUrl`, then create a card with `fileKey`, the PUT's `ETag` as `fileEtag`, `fileName`, `fileSize` and `mimeType` (`cardType` is inferred).

## MCP

Streamable HTTP at `https://teakvault.com/mcp`, with OAuth or a Teak API key. OAuth metadata is at `https://teakvault.com/.well-known/oauth-protected-resource/mcp`; its `authorization_servers` entry names the WorkOS AuthKit issuer, whose `/.well-known/oauth-authorization-server` lists the endpoints.

Tools mirror the API as `teak_v1_*` (such as `teak_v1_search_cards`, `teak_v1_get_card`, `teak_v1_create_card`, `teak_v1_update_card`, `teak_v1_bulk_cards`), plus `search` and `fetch`; https://teakvault.com/docs/mcp lists them all. Deletes (`teak_v1_delete_card` to Trash, `teak_v1_delete_tag`, `teak_v1_delete_folder`, `teak_v1_delete_highlight`, and `delete` in `teak_v1_bulk_cards`) need `confirm: true`. Pass `idempotencyKey` to `teak_v1_create_card` and `teak_v1_bulk_cards` when retrying.

## TypeScript SDK

```bash
npm install teak-sdk
```

```ts
import { createTeakClient, staticTokenProvider } from "teak-sdk";

const teak = createTeakClient({
  baseUrl: "https://teakvault.com/api",
  tokenProvider: staticTokenProvider(process.env.TEAK_API_KEY!),
});

await teak.cards.create({ content: "Saved from an agent", source: "agent", tags: ["agent"] });
```

Groups match the API (`teak.cards`, `teak.tags`, `teak.folders`, `teak.uploads`, `teak.exports`, `teak.me()`). Catch errors by `code`.

## Rules

- The free plan holds 200 cards; saving past it returns `CARD_LIMIT_REACHED`. Everything else is on every plan.
- Files are limited to 100 MB; `.md` and `.markdown` files become text cards, limited to 512 KiB.
- Validate file paths and URLs before passing them on, and keep private card content out of logs.
- When ambiguous, ask whether the user wants a new card, an update or a search.
- Mark test cards uniquely and delete them afterwards.

Docs: https://teakvault.com/docs/cli, https://teakvault.com/docs/api, https://teakvault.com/docs/mcp, apps at https://teakvault.com/apps.
