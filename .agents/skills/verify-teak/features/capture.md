# Capture and notes

Saving notes, links, quotes, palettes, files and recordings, and editing notes: palette colors, tables and `[[` card links. Features: [Capture](#capture), [Palette colors](#palette-colors), [Tables in notes](#tables-in-notes), [Card links](#card-links).

## Sub-features

### Capture

The composer at the top of Everything saves a note, link, quote or hex color; Teak picks the card type, and background processing fills in link titles, palettes, tags and summaries. The sidebar "New" menu also uploads files and records audio.

Each id's expected results are in its step.

- `capture-text`, `capture-link`, `capture-quote`, `capture-palette` (**Text**, **Link**, **Quote**, **Palette**); `capture-resave` (**Save a link again**); `capture-paste-links` (**Paste a list of links**); `capture-focus` (**Focus editor**); `capture-upload` (**Upload**, **Paste an image**, **File links**); `capture-audio` (**Record audio**; a failed save stays to retry or download, [errors](./account.md#errors-and-resilience)).
- `capture-draft` (**Draft**, **Esc**): kept per account across reloads and pages; N from a page without a composer opens Everything with it focused.
- `capture-new-menu`, `capture-narrow` (**New menu**, **Phones and narrow windows**): a recording from the drawer's menu keeps going after it closes.
- `capture-composer-focus`: the focused composer has the `--ring` colour (3 px soft ring), not brand red.
- `capture-composer-search`: only on Everything with no search or filter; `N` during a search goes to `/` and focuses it.

### Palette colors

A palette card's colors can be added and removed after saving, in the card dialog and through the API, MCP, SDK and CLI. Color search follows at once; the AI summary and tags don't refresh.

- `palette-add`: "Add color" takes `#RGB` or `#RRGGBB`, saved as `#RRGGBB`.
- `palette-remove`: "Remove #…" or right-click, with Undo; every copy goes.
- `palette-limits`: 1–12 colors; trashed cards and non-palettes can't change.
- `palette-search`: an added color finds the card, a removed one doesn't.
- `palette-api`: `addColors` / `removeColors` on `PATCH /v1/cards/<id>`, MCP `teak_v1_update_card`, SDK `cards.update`, `teak cards update --add-color/--remove-color`; removes apply first.

### Tables in notes

A user types `/table` in a web note to add a table with a header row, fills it with Tab, and edits rows and columns from a ⋯ menu. Tables are stored as GFM Markdown. The Apple and Android apps show tables read-only and tick checklist items from the card view.

- `table-insert`: "Table" in the slash menu adds a 3×3 table after the current block.
- `table-keys`: Tab moves and adds rows, Enter moves down, Backspace removes an empty table.
- `table-menu`: ⋯ ("Table options", Alt+F10) adds and deletes rows and columns, up to 20 × 200.
- `table-paste` joins pasted lines into one cell and puts a pasted table after the table.
- `table-roundtrip` opens GFM tables unchanged and keeps aligned, ragged, quoted and listed tables literal.
- `table-tiles` shows tables on tiles as "a · b / c · d".
- `table-native`: Apple and Android show tables read-only and tick checklists (`apple-note-tables`, `apple-tasks`, `android-note-tables`, `android-tasks`).

### Card links

Typing `[[` in a note links another card, stored as `[[Title|teak:<cardId>]]` and shown as a pill with the target's current title. An open card lists the notes linking to it under "Linked from"; the API, MCP, SDK and CLI return both directions.

- `link-insert` (**Insert**, **Ranking and room for Save**), `link-pills` (**Live title**, **Open**, **Missing**), `linked-from` (**Linked from**), `link-tiles` (**Tiles**, **Copy text**).
- `links-api` (**API, CLI, MCP**): `links` and `backlinks` on `GET /v1/cards/:id`, `teak_v1_get_card_links`, the SDK's `cards.links`, `teak links <id>`; not in the changes feed.

## How to get to it (user POV)

### Capture

- Textbox "Markdown content" at the top of `/`; `N` focuses it (elsewhere `/?compose=1`), `U` uploads, `R` records.
- Sidebar "New" ("+" when collapsed); phones: the header's "+" "New" (not on Trash).
- Ctrl+K: "New note", "Upload files".

### Palette colors

- Open a palette card; "Add color" sits under the swatches. Apple and Android: [Apple app](./native-apps.md#apple-app-iphone-ipad-mac), [Android app](./native-apps.md#android-app).

### Tables in notes

- A text card, the composer, or Focus (⌘E) → `/table`.
- Apple and Android: open a note under `#scenario-note-tables` or `#scenario-checklists`.

### Card links

- A note, the composer, or Focus (native: Edit) → `[[` → "Link a card" ([apple](./native-apps.md#apple-app-iphone-ipad-mac) `apple-card-link-picker`, [android](./native-apps.md#android-app) `android-card-link-picker`).
- Any open card → "Linked from".
- `teak links <card-id>`, `GET /v1/cards/<card-id>`, `teak_v1_get_card_links`.

## Driving it with e2e MCP, the e2e runner, curl and the CLI

### Capture

**Proved by** `bunx e2e run src/web/markdown-editor-blocks.e2e.ts src/web/focus-mode.e2e.ts src/web/paste-links.e2e.ts src/web/upload-files.e2e.ts` from `packages/tests` (Text, Link, Focus editor).

Preconditions: signed in on `/` ([sign-in](./account.md#sign-in-and-sign-out)), grid loaded, no card with this run's marker.

- **Save a link again.** Again or `http://www.example.com/?verify-<run-id>&utm_source=x`: "Already in Teak · Moved to the top" with "Open", still one card, first. Archived: "Already in Teak · Moved back from Archive". Trashed: nothing saved, text kept, "This link is in Trash" → "Restore": "Restored from Trash · Moved to the top".
- **Paste a list of links.** Paste (`ClipboardEvent` `text/plain`, like `pasteMarkdown` in `packages/tests/src/web/editor-library.ts`) `https://example.com/verify-<run-id>/1` … `/12`: "Save 12 links" (101+: "Save first 100 links") → "Saving links · 8 of 12" → "Saved 12 links". One known of three: "Saved 2 links · 1 already in Teak, moved to the top". The network log shows `POST /v1/link-pastes` (202 `{ id }`), then `GET /v1/link-pastes/<id>` every few seconds until `status` isn't `running`. `/a`, `/b`, `/a`: "Save 2 links". During a save: "Still saving your last links. Try again in a moment." Make the `paste-links` pack's 195 cards by hand (no seed makes it) and paste its ten plus five new: "Saved … of … links · You've reached 200 cards" with "Upgrade".
- **Link inside a sentence.** `Read verify-<run-id> (https://example.com/?verify-<run-id>-s).`: "Open link" opens `https://example.com/?verify-<run-id>-s`; the card reads "Read verify-<run-id>.".
- **Characters.** `verify-<run-id> 3 < 5 & 7 > 2 <b>not bold</b>` reads exactly that.
- **Quote.** `"verify-<run-id> quote"`: "Quote: verify-<run-id> quote", dialog "Quote".
- **Blockquote.** `> verify-<run-id> a quote` (no type sent; the AI may make it a quote): once "Quote: …", tile and dialog read "verify-<run-id> a quote" without the `>`. `> a` then `> b` lose both markers.
- **Palette.** `#2050D0 #F4A261 verify-<run-id>`: "Text: …", then "Palette: …" within 30 s. One code beside words stays text unless the note says "palette".
- **Draft.** Type "verify-<run-id> draft", reload: kept (localStorage `teak:composer-draft:<user id>`; if unstorable, closing the tab asks). Save, reload: empty.
- **Esc.** Escape leaves the composer with text kept; "x" or "/" then runs its shortcut. An open slash or `[[` menu closes first.
- **New menu.** "New": "Note or link", "Upload files", "Record audio" with N, U, R (`exact: false`); "r" with nothing focused: "Recording audio"; `?` lists R under "Anywhere".
- **Phones and narrow windows.** 740 × 900: "u" opens the chooser (`filechooser`), "r" the recorder; Ctrl+K option "Upload files" (tap, not Enter). `devices['iPhone 13']`: header "Search", "View", "New", no key letters. `/?q=design`: no composer, first card under "N cards match".
- **Upload.** Drive the chooser over CDP ("Cloud sessions in detail", `apps/docs/content/docs/(open-source)/development.mdx`); `e2e` `upload` finds no input. "Uploading…", "File uploaded" ("Uploaded <n> files"), an "Image:" / "Video:" / "Audio:" / "Document:" card; `accept` has no `*/*`. Three good files, `x-empty.txt` and a `.exe`: "Uploaded 3 of 5 files. Empty file, nothing to save: x-empty.txt. Teak can't save this type of file: <name>.exe."; over three of a kind: "a, b, c, and 2 more".
- **File links.** Open an uploaded video and audio card and play it: the network log shows the file's `files.<host>/…/stored/file/…` link answer `Range: bytes=0-` with 206 and `Content-Range: bytes 0-<size-1>/<size>`. On that signed link: HEAD gives 200 with `Accept-Ranges`, `Content-Length` and `ETag`; `Range: bytes=10-19` → 206, 10 bytes; `bytes=-5` → the last 5; past the end → 416 `bytes */<size>` (production R2 only; Miniflare answers 206 with the whole file); `If-None-Match: <etag>` → 304, before and after a full GET fills the edge cache. An export's signed ZIP link answers the same. A browser reload doesn't send `If-None-Match` for media, so send it yourself (`packages/tests/src/journey/03-api.e2e.ts` has the local check).
- **Paste an image.** A `paste` `ClipboardEvent` with a `File`: "Uploading…", "File uploaded", an "Image:" card, composer empty; outside any field too.
- **Record audio.** Chromium with `--use-fake-ui-for-media-stream --use-fake-device-for-media-stream`: "Stop and Save" → "Audio recording saved", an "Audio:" card. "Discard" or Escape: nothing saved. A click outside keeps it open.

### Palette colors

**Proved by** `bunx e2e run src/web/palette-colors.e2e.ts` from `packages/tests` (Add, Remove and Undo, Limits).

*Driving it with the e2e MCP server and the CLI.*

- **Make a palette.** Save `#E63946 #F1FAEE #457B9D verify-<run-id>`; about 30 s later it's "Palette: …". Never edit a seeded palette.
- **Search.** Remove it again; `#2A9D8F` + Enter shows chip "Remove #2A9D8F" and the palette; `/?color=457b9d` finds nothing.
- **CLI and API.** With `TEAK_API_URL` (`urls.apiOrigin`) and `TEAK_API_KEY` ([api-cli-mcp](./api-cli-mcp.md#api-cli-and-mcp); on the E2E stack `createApiAccount` from `packages/tests/src/helpers/app.ts`): `bun apps/cli/src/index.ts cards update <id> --add-color 264653 --add-color "#eaac8b" …` until `cards get <id>` lists 12. One more exits 1 "A palette holds up to 12 colors"; `PATCH` `{"removeColors":["#EAAC8B"],"addColors":["#000000"]}` swaps (200). `--add-color teal` exits 2; a text card answers 400 `TYPE_MISMATCH`; removing the last color 400 `INVALID_INPUT` "A palette needs at least one color".
- **MCP.** `teak_v1_update_card` lists `addColors`/`removeColors`; a `removeColors` call answers "Card updated" with the new `colors`.
- **Cleanup.** Delete the palette forever; revoke the key.

### Tables in notes

**Proved by** `bunx e2e run src/web/note-tables.e2e.ts` from `packages/tests` (Insert and fill, Menu, Save and reopen).

*Driving it with Playwright (or e2e MCP).*

Preconditions: no seed makes the `note-tables` pack ([README](./README.md), "Seeding a pack"): make cards by hand or report the step unreachable. Mint a key (`scripts/api-key.ts mint`) to read `GET $SITE/v1/cards/<id>`.

Steps:

- **Round-trip.** Each pack note's `content` and `updatedAt` are unchanged after opening `/?card=<id>`. "An aligned table", "A ragged table" and "A table in a quote" show literal text with no `table` role. The 20 × 200 table scrolls inside its wrapper (`document.documentElement.scrollWidth` equals the viewport).
- **Paste.** Three lines into a cell join into one; a pasted GFM table becomes a second table; ⌘Z removes it.
- **Focus.** ⌘E in a cell opens Focus with the table; Esc twice with no change saves nothing.
- **Native apps.** As in [apple](./native-apps.md#apple-app-iphone-ipad-mac) or [android](./native-apps.md#android-app), with `note-tables` and `checklists` seeded. In "Packing list" tap "Pack item 001": it ticks and drops below open items; `GET $SITE/v1/cards/<id>` shows `- [x] Pack item 001` last with other lines unchanged; the web ticks live. Offline, a tapped box flips back with "Couldn't update the checklist. Try again." Untick afterwards.
- **Clean up.** `DELETE $SITE/v1/cards/<id>` then `?permanent=true`; the pack's by tag (`GET $SITE/v1/cards?tag=scenario-note-tables`), never by keyword.

### Card links

**Proved by** `bunx e2e run src/web/card-links.e2e.ts` from `packages/tests` (Insert, Live title, Open).

Preconditions: no seed makes the `card-links` and `backlinks` packs ([README](./README.md), "Seeding a pack"); locally make the cards by hand or report the step unreachable. Pills and "Linked from" update within a second of a save.

Steps:

- **Ranking and room for Save.** With "verify-<run-id>-1" and "verify-<run-id>-12.txt", `[[verify-<run-id>-1` lists the first first. "Save" stays uncovered while the list is open (also at 390 px): the list stops above it or opens above the caret.
- **Missing.** `#scenario-card-links` → "Broken links": pills for the trashed card, "Gone" and "Someone else's" read "Missing card". Restoring "Trashed target" brings its title back; trash it again.
- **Linked from.** `#scenario-backlinks` → "Hub with 60 backlinks": 50 notes and "and more", the archived source included, the trashed one not; a row opens.
- **Tiles.** "Links to itself" reads "Links to itself: Me", no `teak:`. `garden plan` finds the linking note.
- **Copy text.** `c` on a note with a pill: "Copied text"; `navigator.clipboard.readText()` (context granted `clipboard-read`) has the title, no `[[` or `teak:`.
- **API, CLI, MCP.** With a minted key: `curl -H "Authorization: Bearer $TEAK_API_KEY" "$BASE/v1/cards/<hub-id>"`: 59 `backlinks`, `backlinksTruncated: false` for the 60-link hub; 100 and `true` for the 120-link card; `GET /v1/cards/changes?since=0` items have no `links`. `TEAK_API_URL=$BASE TEAK_API_KEY=$TEAK_API_KEY bun apps/cli/src/index.ts links <hub-id>` prints "Linked from" lines (`--json`: the four fields). MCP `teak_v1_get_card_links` matches.

## Gotchas

### Capture

- "Save" and "Focus" appear only with content; scope "Save" to the composer. Typing before it's ready can be lost.
- A leading `# `, `- `, `> ` or `/` always saves as text.
- Text with a URL becomes a link card that keeps its text; trailing punctuation isn't part of the link, brackets the URL opens (`…/wiki/Teak_(wood)`) are.
- A draft splits into links only when every non-empty line is one http(s) URL (plain, self-titled, or `<…>`), at least two.
- Paste jobs save 10 links, then ~30 a minute (100 take 3–4 minutes), one per account on the server; closing the tab drops only the toast.
- Processing shows only an aria-hidden bar; watch the card's name. The summary is in the dialog's "Summary". An emptied note shows "Empty note".
- Free plan: 200 cards ("Free card limit reached", "Upgrade" → `/settings/plan`); bursts: "Too many cards created. Please wait a moment." Delete what each run creates.
- Files share one queue (`card_create_submitted` {via: `file_upload`} per file); after a limit hit the rest aren't sent.
- Test video with WebM (VP9).
- Image tiles and the image dialog load resized copies from `files.<host>/__images/…`, which answer 200 to `If-None-Match`; only `…/stored/file/…` links answer Range and 304.
- Drops on the composer are refused ("Paste text or Markdown into this note."), as are files pasted into a card's note ("Paste plain text or Markdown.").
- A silent upload retries after a minute, twice, then "The upload stopped responding. Check your connection and try again." (hold the first `PUT` with `page.route`: "File uploaded" after ~62 s).

### Palette colors

- Plain text `#2A9D8F` (from `?q=`) searches the card's text, not its colors.
- The toast waits for the server; slow drivers can miss its 10 s.
- Escape outside the popover closes the dialog.

### Tables in notes

- The ⋯ menu acts on the cursor's cell: Tab into a new column before deleting it.
- The `[[` menu doesn't open in a cell.
- One aligned, ragged or nested table keeps the whole web note literal ("Checklist with a table"); native apps keep only that table literal.

### Card links

- Another account's card never makes a backlink; it shows "Missing card".
- Notes tagged `secret` or `hidden` never appear in "Linked from" or `backlinks`.
- A note indexes at most 500 linked cards; later pills still render.
- Tokens inside code aren't links. "```code```" on one line is inline code, so links after it count (save it, a blank line and a token via `POST /v1/cards`; `links` lists the target).
- Native apps show the raw token in Edit; their picker uses `cards:searchCardLinkSuggestions`.
- Bold or italic around a link keeps the note as literal Markdown.
