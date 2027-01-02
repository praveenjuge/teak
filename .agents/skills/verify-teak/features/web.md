# Web app

A step that a spec already proves isn't written out here: run the **Proved by** specs, then drive what is listed.

## Sign in and sign out

- `auth-redirect`, `auth-sign-in`, `auth-return`, `auth-signed-in-entry`, `app-loading-frame`, `auth-site-hint`, `auth-sign-out-settings`, `auth-sign-out-palette`, `auth-first-sign-in`, `auth-first-paint`

**Reach it:**

- Any app URL or `/sign-in` signed out; Settings → "Sign out" or Ctrl+K → "sign out"; teakvault.com's header (locally `bun run --cwd apps/docs build:site`, then `bunx blume preview` in `apps/docs`).

**Proved by** `bunx e2e run src/web/sign-in-entry.e2e.ts src/journey/07-account-lifecycle.e2e.ts src/web/data-layer.e2e.ts src/web/errors-pages.e2e.ts src/web/search-url.e2e.ts` from `e2e` (Redirect, Sign in, Deep link, Sign out, Signed-in entry, First paint, Missing page and card, Early input).

Preconditions: `open_session` starts signed out; credentials are `account.email` and `account.password` in `.agents/.state/stack.json`.

- **Site hint.** `teak_session_hint=1` is set on sign-in and cleared on sign-out. On the built site with it: "Open Teak", no "Login" or "Register".
- **Page token.** The library's first reads use the token the page was rendered with. The page asks `POST /app/session/token` for a new one shortly before it ends, on return to the tab, or when the backend refuses it.
- **Loading frame.** With `/assets/**.js` blocked the page shows the sidebar, header, search and placeholders, no spinner. The first cards and the interactive grid use the same tile elements.
- **Slow session check.** After a warm load, hang API calls with ``context.route(`${apiOrigin}/v1/**`, () => {})`` and reload: the grid stays 12 s, no "We couldn't check your session."
- **Signed out elsewhere.** End the session with `POST <emulatorOrigin>/user_management/sessions/revoke`, move the page's `Date.now` past the token's end and focus the window: the page says "Please sign in again.", and "Sign in" opens the emulator.

**First sign-in** (local stacks):

- `POST <emulatorOrigin>/user_management/users` with `Authorization: Bearer sk_test_default` and `{"email":"dev+verify-<run-id>@example.org","email_verified":true,"first_name":"Verify","last_name":"Run","password":"…"}`.
- `sqlite3 "file:<D1 file>?immutable=1" "SELECT email, email_verified, name FROM users WHERE workos_user_id = '<id>'"` prints nothing ([backend](./backend.md#backend) has the D1 file).
- Sign in: `/` opens within seconds; the query now prints the address, `1`, "Verify Run". Delete the account from Settings → Security.

**Gotchas:**

- Hosted WorkOS says "Continue with email"; the emulator says "Continue". Never use its social sign-in links.
- On `127.0.0.1` set the hint cookie by hand.
- Make new accounts only on a local stack (`src/journey/01-signup.e2e.ts`).
- Security's device sign-outs end sessions, other runs' included.
- "Please sign in again.", "We couldn't check your session", 503 "Sign-in is temporarily unavailable" or 400 "Invalid sign-in origin.": reopen the session, run the doctor, read `.agents/.state/stack.log`.

## Settings

- `settings-open`, `settings-account`, `settings-overview`, `settings-nav`, `app-shell-skip`, `focus-ring`, `settings-shortcut`, `settings-theme`, `settings-devices`, `settings-data-scope`, `settings-apps`, `settings-api-key-create`, `settings-api-key-revoke`, `settings-api-key-regenerate`, `settings-plan`, `settings-delete-account`, `settings-legacy-link`, `not-found`

**Reach it:**

- Sidebar "Settings", `G` `S`, or `/settings` (Account), `/plan`, `/appearance`, `/integrations` (API keys), `/security` and `/data` under it; any "Upgrade" lands on `/settings/plan`; Security → "Delete your account".

**Proved by** `bunx e2e run src/web/settings-account.e2e.ts src/web/settings-navigation.e2e.ts src/web/settings-theme.e2e.ts src/web/settings-look.e2e.ts src/web/composer-and-settings.e2e.ts src/web/command-palette.e2e.ts src/web/errors-pages.e2e.ts src/web/library-return.e2e.ts` from `e2e` (Navigate, Theme, Devices, Plan, Delete account (don't), Old links, Not found, Back keeps the library's place, Restored cards).

Preconditions: signed in ([sign-in](./web.md#sign-in-and-sign-out)); no key named for this run (at most 10 active keys).

- **Card and folder dialogs.** Escape or cancel in Edit link, New folder, and a tag's rename, merge and delete changes nothing and returns the focus to what opened it. The same for Delete forever's confirmation over an open card.
- **Data per page.** With `injectFaults(page, { observe })` (`.agents/skills/verify-teak/scripts/api-faults.cjs`): Plan and Appearance ask for no sessions, API keys or exports; Integrations, Security and Import & export one of them each.
- **Devices on first paint.** `/settings/security` comes from the server with the device rows, not "Loading devices…"; its `layout-shift` sum stays under 0.01.
- **Create a key.** "Create key" opens a dialog. Name it "verify-teak run", Enter: "New API key" and "Copy", shown once; a press outside keeps it open, "Done" closes it. Then it's listed as `teakapi_secret_live_<prefix>_••••••••`. Never copy the key out.
- **Revoke.** With two new keys, revoke the older: the focus goes to the next "Revoke …". "Revoke all keys": Cancel; never confirm on the shared account.
- **Revoked key stops.** `bun .agents/skills/verify-teak/scripts/api-key.ts mint` (listed "verify-teak"), `check` → 200; revoke it in the list: `check` → 401 within 15 s; `revoke` clears the file. Revoke every key the run made.
- **Back from checkout.** `/settings/plan?checkout=success`: free shows "Finishing your upgrade. This takes a few seconds."; Pro shows "Welcome to Pro!" and drops the param. Real checkout needs Polar (not local).
- **Focus.** Tab on `/settings`: "Skip to content", then Enter and Tab: "Sign out", URL unchanged. Every focused control shows a 2 px gray ring; a field, a thin border with a faint halo.
- **Red text.** axe `color-contrast` (`node_modules/axe-core/axe.min.js`, a context with `bypassCSP: true`) finds nothing on Settings at 390 px, light or dark.
- **Phone.** 390 px German: summaries wrap, never "…"; the email breaks only before `@`.

**Gotchas:**

- Key, device and app actions run only on their dialog's confirm; "Revoke all keys" kills other recipes' keys too.
- Screenshots after "Create key" show the full key: keep them out of PRs or revoke first.
- "Sign out other devices" does 20 per press; "Sign out <device> (this device)" ends this session.
- A signed-out device's token gets 401 from `/v1` at once and its sockets close. Wait 2 s between its sign-in and sign-out: tokens carry whole seconds.
- Revoking a key or disconnecting an app closes every key's and app's sockets (live: 4001); valid ones reconnect. Devices' stay open.

## Language

User docs: [Features → Language](../../../../apps/docs/content/docs/features.mdx#language).

- `language-row`, `language-switch`, `language-persist`, `language-formats`, `language-errors`, `language-pseudo`, `language-api`, `language-sign-out`, `apple-language`, `android-language`

**Reach it:**

- Settings → Appearance → "Language"; `?__locale=en-XA` in development.
- Apple: Settings → Language (Mac: General → Language), or the system's per-app language. Android: Settings → Appearance → Language, or system Settings → Apps → Teak Dev → Language.

**Proved by** `bunx e2e run src/web/language.e2e.ts src/web/i18n-pseudo.e2e.ts` from `e2e` (Switch, Pseudo-locale).

Preconditions: start in English.

Steps:

- **Persistence.** `GET $SITE/v1/me`: `"locale":"de"`. `bun apps/cli/src/index.ts whoami`: "Language: Deutsch".
- **Account wins.** With the account German, `document.cookie = "teak-locale=ja; path=/"` and reload: German within a second, cookie `teak-locale=de`.
- **Formats.** Two selected cards: "2 Karten ausgewählt". Link dates read "24. Okt. 2026". `is:fav type:image` still works.
- **Every language.** Screenshot all eight on `/`, a card dialog and Settings at 390 and 1440 px.
- **Apple.** [Apple app](./apps.md#apple-app-iphone-ipad-mac): Language → Deutsch turns every screen German, with "Rückgängig"; `/v1/me` reads `"de"`. The app follows a change on the web within seconds, and iOS's per-app language.
- **Android.** [Android app](./apps.md#android-app): the same, with `adb shell am start -a android.settings.APP_LOCALE_SETTINGS -d package:com.praveenjuge.teak.debug` for the system's setting.
- **Clean up.** Language → English; `/v1/me` says `"locale":"en"`.

**Gotchas:**

- Production ignores the pseudo-locale; it's never saved, so the select shows English.
- Server-made text stays English: link facts, bylines, prices, import errors, connection names, and the API, MCP and CLI.
- Signed in, native apps use the account's language (English if never chosen); signed out, the device's.
- To set the account's language directly: `PATCH <apiOrigin>/v1/me` with `{"locale":"de"}` and a session token (`scripts/api-key.ts session`, or Apple's `TEAK_UI_TEST_SESSION`).
- Apple system controls switch only after a relaunch.

## Installed web app

User docs: [Features → Install the web app](../../../../apps/docs/content/docs/features.mdx#install-the-web-app).

- `web-install-manifest`, `web-install-worker`, `web-install-share-text`, `web-install-share-files`, `web-install-share-fallback`, `web-install-signed-out`

**Reach it:**

- Chrome or Edge: **Install Teak**; Safari: **File → Add to Dock**; iPhone: **Share → Add to Home Screen**. Android Chrome or ChromeOS: **Share** → **Teak**.

**Proved by** `bunx e2e run src/web/install.e2e.ts` from `e2e`.

- `curl -sI <web>/sw.js` shows the worker's headers; `curl -s -i -X POST -F text=hi -F files=@<png> <web>/share` shows the fallback's 303 to `/?compose=1&text=hi&share=missing`.
- A real share sheet needs an Android emulator with Chrome and HTTPS.

**Gotchas:**

- The Claude desktop app's browser doesn't register service workers; use the e2e runner's Chromium.
- Wait for `navigator.serviceWorker.controller` before posting a share.
- A form posted to `/share` from another origin still hits the worker.

## Opening from the browser's own copy

The service worker shows the library page it kept at once, then takes the server's (`apps/web/src/lib/share/shareWorker.ts`, `savedPage.ts`).

- `web-saved-page-open`, `web-saved-page-offline`, `web-saved-page-sign-out`

**Reach it:** open `<web>/`, close the tab, and open it again.

**Proved by** `bunx e2e run src/web/saved-page.e2e.ts` from `e2e`.

- A page from the browser has no `#token` element; the server's has one. A reload always asks the server.
- The first visit only starts the worker, so open the library twice before looking for a kept page.
- Offline, the library must still show its cards. Signing out must leave no `teak-app-pages-v1` in `caches.keys()`.

## Moves and click speed

A card grows out of its tile and goes back (`apps/web/src/styles/viewTransitions.css`).

- `web-card-move`, `web-click-speed`

**Reach it:** open `<web>/`, click a card, and press Escape.

**Proved by** `bunx e2e run src/web/card-move.e2e.ts src/web/click-speed.e2e.ts src/web/dropdowns.e2e.ts` from `e2e`.

- Menus and selects open with no animation, and their code arrives while the page is idle (`apps/web/src/components/menus.ts`).
- To see a move halfway, pause `document.getAnimations()` once the transition is ready.
- Two elements named `open-card` at once cancel the move. A closing card still shows for a moment, so it gives the name up.

## Errors and resilience

User docs: [Features → Saving while offline or when a save fails](../../../../apps/docs/content/docs/features.mdx#saving-while-offline-or-when-a-save-fails).

- `errors-page`, `errors-sidebar-folders`, `errors-tags-summary`, `errors-recording-save`, `errors-media-refresh`, `errors-bulk-delete-forever`, `errors-sign-out`, `errors-offline`, `errors-theme-toggle`, `errors-delete-account`

**Reach it:**

- Any library page, `/tags`, Settings, the sidebar's Folders. "New" → "Record audio" (`R`). Link tiles and media dialogs. `/trash` → "Delete forever". Ctrl+K "Sign out", "Toggle theme". Offline. Settings → Account → "Delete account".

**Proved by** `bunx e2e run src/web/errors-reads.e2e.ts src/web/offline.e2e.ts` from `e2e` (Page, Tags summary, Offline).

*Driving it with Playwright.*

`scripts/api-faults.cjs` fails or rewrites chosen `/v1` requests of one page; `page.route` fails images. Sign in first and save `storageState`.

- **Recording.** Chromium with `--use-fake-ui-for-media-stream --use-fake-device-for-media-stream`, mic allowed; `failRequest: (n) => n === "POST /v1/uploads"`. `r`, 2 s, "Stop and Save": "Couldn't save the recording. Try again, or download it to keep it." with "Discard", "Download", "Try again"; nothing saved.
- **Link image.** "Tomato soup" preview (`link-preview-image%2F`) → 404, `failRequest: (n) => n.startsWith("POST /v1/cards/") && n.endsWith("/media-url")`; search `tomato`: screenshot shown, no page error.
- **Picture after a lost refresh.** "Coral lily"'s grid image → 403 unless `teak_retry`, and the first `/media-url` request aborted: the plain color, then the picture about 1 s later. With every request aborted it stays the plain color, never the browser's broken picture.
- **Bulk delete forever.** Two trashed marked notes; `failRequest: (n, args) => n === "DELETE /v1/cards/<first id>" && args.permanent === "true"`; `/trash?q=<marker>`, select both, "Delete forever": "1 card selected". Delete both via the API.

**Gotchas:**

- Inject faults before the first navigation; the browser rereads what the server render read on mount, so faults still show.
- Don't delete the stack's dev account.

## Capture

User docs: [Features → Card types](../../../../apps/docs/content/docs/features.mdx#card-types), [Saving](../../../../apps/docs/content/docs/features.mdx#saving).

- `capture-text`, `capture-link`, `capture-quote`, `capture-palette`, `capture-resave`, `capture-paste-links`, `capture-note-window`, `capture-upload`, `capture-audio`, `capture-draft`, `capture-new-menu`, `capture-narrow`, `capture-composer-focus`, `capture-composer-search`

**Reach it:**

- The first card, button "New note", or `N` on any page (`/?compose=1` too) → window `[data-note-window]`, textbox "Markdown content", `U` uploads, `R` records.
- Sidebar "New" ("+" when collapsed); phones: the header's "+" "New" (not on Trash).
- Ctrl+K: "New note", "Upload files".

**Proved by** `bunx e2e run src/web/markdown-editor-blocks.e2e.ts src/web/note-window.e2e.ts src/web/paste-links.e2e.ts src/web/upload-files.e2e.ts src/web/markdown-editor-drafts.e2e.ts src/web/markdown-editor-early-typing.e2e.ts src/web/record-audio.e2e.ts src/web/audio-preview.e2e.ts src/web/keyboard.e2e.ts` from `e2e` (Text, Link, Note window, Draft, Upload, Record audio, Audio preview, New menu keys).

Preconditions: signed in on `/`, grid loaded, no card with this run's marker.

- **Save a link again.** Again, or as `http://www.example.com/?verify-<run-id>&utm_source=x`: "Already in Teak · Moved to the top", still one card, first. Archived: "Moved back from Archive". Trashed: nothing saved, text kept, "This link is in Trash" → "Restore".
- **Paste a list of links.** Twelve links are "Save 12 links"; 101 or more, "Save first 100 links". A second paste meanwhile: "Still saving your last links." Near the limit: "Saved … of … links · You've reached 200 cards" with "Upgrade".
- **Link inside a sentence.** `Read verify-<run-id> (https://example.com/?verify-<run-id>-s).` opens without the bracket; the card reads "Read verify-<run-id>.".
- **Quote.** `"verify-<run-id> quote"` is a quote at once; `> verify-<run-id> a quote` may become one, without the `>`.
- **Palette.** `#2050D0 #F4A261 verify-<run-id>`: "Palette: …" within 30 s. One code beside words stays text.
- **Note window.** Escape, X and a click outside save; "Discard" doesn't, and its message has "Undo". On a note's panel "Edit" (Ctrl+E) opens the same window; "Done" goes back, and no tile moves.
- **Before the page is live.** Hold `/assets/**.js` back a second, press N and type: every letter is in the note, and no card is archived. `/` puts the cursor in the search field and selects what it holds. On a page without the first card (Tags, Favorites) the note window opens once the page is live, with what was typed.
- **Paste on the library.** A link: "Link saved" with "Undo". Other text: the window.
- **Draft.** Reload keeps it, on the first card (localStorage `teak:composer-draft:<user id>`); saving clears it.
- **Phones and narrow windows.** 740 × 900: "u" opens the chooser, "r" the recorder. `devices['iPhone 13']`: header "Search", "View", "New", no key letters. `/?q=design`: no composer.
- **Upload.** Drive the chooser over CDP ("Cloud sessions in detail", `apps/docs/content/docs/(open-source)/development.mdx`); `e2e` `upload` finds no input. Three good files, an empty one and a `.exe`: "Uploaded 3 of 5 files." with a reason for each of the others.
- **Odd system types.** `POST /v1/uploads` with `rows.csv` as `text/comma-separated-values` or `memo.m4a` as `audio/mpeg` is taken by the file name. `photo.png` as `video/mp4`: `400 TYPE_MISMATCH`.
- **File links.** The signed `files.<host>/…/stored/file/…` link of an uploaded video answers `Range` with 206 and `If-None-Match` with 304; past the end is 416 on production R2 only (Miniflare answers 206). An export's ZIP link answers the same.
- **Instant upload card.** A picked, dropped or pasted file shows a disabled card at once with "Uploading <n>%". Abort its `PUT` with a route: "Upload failed" with "Retry" and "Remove"; Retry ends in the real card.
- **The server makes the card.** The network log shows `POST /v1/uploads` with `card`, then the `PUT`, and no `POST /v1/cards`. Close the tab once the `PUT` is sent: the card is there on the next open.
- **Checked just after.** A picture's local preview stays up until the stored one loads: no empty tile or change of height. `broken.svg` holding `<svg nope` ends as a card reading "This file couldn’t be read. Upload it again.", with no Download.
- **BMP.** `scan.bmp` ends as a picture card named "scan.png", with the same pixels (`apps/backend/src/images/bmp.ts`). One over 25 MB, or compressed, can't be read.

**Gotchas:**

- "Save" and "Discard" appear only with content.
- A leading `# `, `- `, `> ` or `/` always saves as text.
- Text with a URL becomes a link card that keeps its text; trailing punctuation isn't part of the link, brackets the URL opens (`…/wiki/Teak_(wood)`) are.
- Paste jobs save 10 links, then ~30 a minute (100 take 3–4 minutes), one per account on the server; closing the tab drops only the toast.
- Processing shows only an aria-hidden bar; watch the card's name. The summary is in the dialog's "Summary". An emptied note shows "Empty note".
- Free plan: 200 cards ("Free card limit reached", "Upgrade" → `/settings/plan`); bursts: "Too many cards created. Please wait a moment." Delete what each run creates.
- Image tiles and the image dialog load resized copies from `files.<host>/__images/…`, which answer 200 to `If-None-Match`; only `…/stored/file/…` links answer Range and 304.
- Drops on the composer are refused ("Paste text or Markdown into this note."), as are files pasted into a card's note ("Paste plain text or Markdown.").
- A silent upload retries after a minute, twice, then "The upload stopped responding. Check your connection and try again." (hold the first `PUT` with `page.route`: "File uploaded" after ~62 s).

## Palette colors

User docs: [Features → Card types](../../../../apps/docs/content/docs/features.mdx#card-types).

- `palette-add`, `palette-remove`, `palette-limits`, `palette-search`, `palette-api`

**Reach it:**

- Open a palette card; "Add color" sits under the swatches. Apple and Android: [Apple app](./apps.md#apple-app-iphone-ipad-mac), [Android app](./apps.md#android-app).

**Proved by** `bunx e2e run src/web/palette-colors.e2e.ts` from `e2e` (Add, Remove and Undo, Limits).

*Driving it with the e2e MCP server and the CLI.*

- **Make a palette.** Save `#E63946 #F1FAEE #457B9D verify-<run-id>`; about 30 s later it's "Palette: …". Never edit a seeded palette.
- **Search.** Remove it again; `#2A9D8F` + Enter shows chip "Remove #2A9D8F" and the palette; `/?color=457b9d` finds nothing.
- **CLI and API.** `bun apps/cli/src/index.ts cards update <id> --add-color 264653 …` until it holds 12; one more exits 1 "A palette holds up to 12 colors". `PATCH` with `removeColors` and `addColors` swaps. Removing the last color: 400 "A palette needs at least one color".
- **Cleanup.** Delete the palette forever; revoke the key.

**Gotchas:**

- Plain text `#2A9D8F` (from `?q=`) searches the card's text, not its colors.
- The toast waits for the server; slow drivers can miss its 10 s.
- Escape outside the popover closes the card.

## Tables in notes

User docs: [Features → Tables in notes](../../../../apps/docs/content/docs/features.mdx#tables-in-notes).

- `table-insert`, `table-keys`, `table-menu`, `table-paste`, `table-roundtrip`, `table-tiles`, `table-native`

**Reach it:**

- A new note, or Edit (⌘E) on a text card → `/table`.
- Apple and Android: open a note under `#scenario-note-tables` or `#scenario-checklists`.

**Proved by** `bunx e2e run src/web/note-tables.e2e.ts` from `e2e` (Insert and fill, Menu, Save and reopen).

*Driving it with Playwright (or e2e MCP).*

Preconditions: no seed makes the `note-tables` pack ("Before driving" in [the skill](../SKILL.md#before-driving)): make cards by hand or report the step unreachable. Mint a key (`scripts/api-key.ts mint`) to read `GET $SITE/v1/cards/<id>`.

Steps:

- **Round-trip.** Each pack note's `content` and `updatedAt` are unchanged after opening `/?card=<id>`. "An aligned table", "A ragged table" and "A table in a quote" show literal text with no `table` role. The 20 × 200 table scrolls inside its wrapper (`document.documentElement.scrollWidth` equals the viewport).
- **Native apps.** With `checklists` seeded, tap "Pack item 001" in "Packing list": it ticks and drops below open items, `GET $SITE/v1/cards/<id>` shows `- [x] Pack item 001` last with other lines unchanged, and the web ticks live. Offline, a tapped box flips back with "Couldn't update the checklist. Try again." Untick afterwards.
- **Clean up.** `DELETE $SITE/v1/cards/<id>` then `?permanent=true`; the pack's by tag (`GET $SITE/v1/cards?tag=scenario-note-tables`), never by keyword.

**Gotchas:**

- The ⋯ menu acts on the cursor's cell: Tab into a new column before deleting it.
- The `[[` menu doesn't open in a cell.
- One aligned, ragged or nested table keeps the whole web note literal ("Checklist with a table"); native apps keep only that table literal.

## Card links

User docs: [Features → Link cards](../../../../apps/docs/content/docs/features.mdx#link-cards).

- `link-insert`, `link-pills`, `linked-from`, `link-tiles`, `links-api`

**Reach it:**

- A new note, or Edit on a note → `[[` → "Link a card" ([apple](./apps.md#apple-app-iphone-ipad-mac) `apple-card-link-picker`, [android](./apps.md#android-app) `android-card-link-picker`).
- Any open card → "Linked from".
- `teak links <card-id>`, `GET /v1/cards/<card-id>`, `teak_v1_get_card_links`.

**Proved by** `bunx e2e run src/web/card-links.e2e.ts` from `e2e` (Insert, Live title, Open).

Preconditions: no seed makes the `card-links` and `backlinks` packs ("Before driving" in [the skill](../SKILL.md#before-driving)); locally make the cards by hand or report the step unreachable. Pills and "Linked from" update within a second of a save.

Steps:

- **Ranking and room for Save.** With "verify-<run-id>-1" and "verify-<run-id>-12.txt", `[[verify-<run-id>-1` lists the first first. "Save" stays uncovered while the list is open, also at 390 px.
- **Missing.** `#scenario-card-links` → "Broken links": pills for the trashed card, "Gone" and "Someone else's" read "Missing card". Restoring "Trashed target" brings its title back; trash it again.
- **Linked from.** `#scenario-backlinks` → "Hub with 60 backlinks": 50 notes and "and more", the archived source included, the trashed one not; a row opens.
- **Copy text.** `c` on a note with a pill: "Copied text"; `navigator.clipboard.readText()` (context granted `clipboard-read`) has the title, no `[[` or `teak:`.
- **API, CLI, MCP.** `GET $BASE/v1/cards/<hub-id>` has 59 `backlinks`, `backlinksTruncated: false`; the 120-link card 100 and `true`. `bun apps/cli/src/index.ts links <hub-id>` and MCP `teak_v1_get_card_links` match.

**Gotchas:**

- Another account's card never makes a backlink; it shows "Missing card".
- Notes tagged `secret` or `hidden` never appear in "Linked from" or `backlinks`.
- A note indexes at most 500 linked cards; later pills still render.
- Tokens inside code aren't links. "```code```" on one line is inline code, so links after it count (save it, a blank line and a token via `POST /v1/cards`; `links` lists the target).
- Native apps show the raw token in Edit; their picker uses `cards:searchCardLinkSuggestions`.
- Bold or italic around a link keeps the note as literal Markdown.

## Find

User docs: [Features → Smart search](../../../../apps/docs/content/docs/features.mdx#smart-search), [Sort and share a search](../../../../apps/docs/content/docs/features.mdx#sort-and-share-a-search), [Sidebar](../../../../apps/docs/content/docs/features.mdx#sidebar).

- `find-search`, `find-url`, `find-word-match`, `find-slash`, `find-qualifiers`, `find-enter`, `find-clear`, `find-view`, `find-order`, `find-highlights`, `find-saved-order`, `find-results`, `find-nav`, `find-header`, `find-palette`, `find-empty`, `find-save-note`, `find-live`, `find-search-everything`

**Reach it:**

- The header combobox ("Search everything", "Search favorites", …) or `/`; Ctrl+K (⌘K); sidebar links; `g e`, `g f`, `g a`, `g t` (Trash), `g l` (Tags), `g s`.

**Proved by** `bunx e2e run src/web/search-qualifiers.e2e.ts src/web/search-url.e2e.ts src/web/revisit.e2e.ts src/web/sidebar-navigation.e2e.ts src/web/folders.e2e.ts src/web/tags.e2e.ts src/web/offline.e2e.ts src/web/sort-orders.e2e.ts src/web/card-menu.e2e.ts src/web/command-palette.e2e.ts src/web/keyboard.e2e.ts` from `e2e` (Search, Chips, Search in the URL, Revisit, Sidebar, Folder, Smart folder, Local library offline, Sort orders, Card menu, Command palette, Selection).

Precondition: a card holding this run's marker ([capture](./web.md#capture) or the API).

- **Some of the words.** Save by API an espresso guide and a cappuccino guide that both mention a double shot; a minute later, a search for `<run-id> cappuccino` also finds the espresso one, with `matchedByMeaning: true`. Don't search earlier: an empty ranking is cached 10 minutes.
- **Typed addresses.** `/?type=link,image`, `/?color=red,blue`, `/?q=tag:design` and `/?q=a,b` open (no redirect loop), the address respells to `%2C` and `%3A`, and the console has no hydration error.
- **Did you mean.** Tag a favorite `kestrel-<run-id>`; `is:fav kestral-<run-id>` + Enter offers the right spelling and a "Remove …" per chip.
- **Local library.** IndexedDB `teak-library-<user id>` exists; switching to Favorites, Archive, a tag or a folder sends no `/cards/library` request; a word search shows tiles before the server answers. Sign out: the database is gone.
- **Search everything.** "soup" on `/archive` + Enter → "Search everything": `/?q=soup`; Back returns to `/archive?q=soup`.
- **Closest by meaning.** `/?q=lilies` (wait 10 s): only "Coral lily.webp", with "Hide related"; no "Nothing found" while waiting. `/?q=zxqvbnm`: "Nothing found".
- **More like this.** `?q=like:<id>`, chip "Similar to · <title>", closest cards first, never the card itself or the whole library.
- **Tag chip in a card.** Tap tag `verify tag 🎉 with spaces` in a card: it closes, and the URL is `q=tag:"…"` without `card=`.
- **Revisit.** One card at a time over the whole window. The keys still work after clicking "Archive". Drag past 96 px: "Release to keep" or "Release to archive". Space opens the card over the deck. Keep one, archive one, reload: "1 of 18". A second browser on the account shows the same deck.
- **Plurals.** With a note "verify-<run-id> banana bread", `/?q=bananas` shows it, and it isn't marked related. A note with only "bananarama" isn't there, unless it is marked related.
- **Accents.** With a note "verify-<run-id> Crème brûlée", `/?q=creme brulee` shows it, and it isn't marked related.
- **Highlight search.** A word only a highlight holds finds its link, whose tile shows "Matched highlight" and the passage; a word only its note holds, "Matched note".
- **Navigation.** Hover Favorites, Tags, a folder and Settings, let the requests finish, then open each within five seconds: no repeat request.
- **First load.** With a normal browser UA the response streams: the sidebar and a skeleton, then the grid (a bot UA, the e2e browser's included, gets the whole page at once). Each card ID appears once.
- **Live edits.** With Everything open in two tabs, a favorite in one updates just that tile in the other, which keeps its scroll position.
- **Load on demand.** On a fresh visit, Settings and the folder dialogs load no script until someone heads for them. An open card's code loads once the page is idle.
- **Tags.** `g l`: the Tags page. Tag `Verify-<run-id> Casing` shows that casing; `GET $SITE/v1/tags` the lowercase key. A tag opens `/?tag=<tag>`; one `back` returns.

**Gotchas:**

- Enter acts on color, style, time and command words; keep them out of markers.
- Nonsense words can still match a bare URL or one-line note by meaning; use `tag:zzzz-no-match-<run-id>` for an empty search. Empty word searches wait up to 6 s for meaning matches.
- API-made cards reach search after a delay; processing can rename them, so match by marker.
- Home stays mounted behind folders, so text can appear twice in the DOM; trust `observe`.

## Search operators

User docs: [Features → Smart search](../../../../apps/docs/content/docs/features.mdx#smart-search).

- `ops-exclude`, `ops-or`, `ops-groups`, `ops-suggest`, `ops-pills`, `ops-hidden`, `ops-smart-folders`, `ops-shortcuts`, `ops-api`

**Reach it:**

- Search box (`/`), the `?` sheet, the pack's smart folders.
- Apple and Android: `apple-search-operators` in [apple](./apps.md#apple-app-iphone-ipad-mac), `android-search-operators` in [android](./apps.md#android-app). Hints come from `packages/shared/search/suggestionHints.ts`.

**Proved by** `bunx e2e run src/web/search-operators.e2e.ts` from `e2e` (Exclude, Suggestions, OR and groups, Smart folders).

Preconditions: no seed makes the `search-operators` pack ("Before driving" in [the skill](../SKILL.md#before-driving)): make the cards a counted step reads by hand, or report it unreachable. The counts below assume that pack: 400 cards, folders "Inbox" and "Reading list", three smart folders.

Expected counts with that pack:

| Search, written as `#scenario-search-operators (…)` | Cards |
| --- | --- |
| `design` | 90 |
| `design -figma` | 60 |
| `#inspo -type:image` | 20 |
| `tag:fonts OR tag:type` | 55 |
| `tag:hidden OR tag:fonts` | 45 (the 10 hidden diaries appear only here) |
| `-tag:hidden diary` | 0 |
| `price:<100 OR price:>300` | 9 |

Steps:

- **API, CLI, MCP.** `GET $SITE/v1/cards?q=%23scenario-search-operators%20design%20-figma&limit=100`, `bun apps/cli/src/index.ts search '#scenario-search-operators (tag:fonts OR tag:type)' --all --json` and MCP `teak_v1_search_cards` give the table's counts.
- **Clean up.** List ids with `GET $SITE/v1/cards?tag=scenario-search-operators&limit=100`, with `&archived=only`, and `q=%23scenario-search-operators%20tag%3Ahidden`; trash them with `POST $SITE/v1/cards/bulk` (`"operation":"delete"`, 100 a call), then `DELETE $SITE/v1/cards/<id>?permanent=true` each. Delete the folders. Never clean up by keyword.

**Gotchas:**

- `-design` also drops "designer".
- In a shell, quote searches with `-` and pass a leading one after `--` (`teak search -- -tag:old`).
- Pills reorder: `-figma design` becomes `design -figma`.

## Pinned cards

User docs: [Features → Pinned cards](../../../../apps/docs/content/docs/features.mdx#pinned-cards).

- `pin-toggle`, `pin-strip`, `pin-mark`, `pin-reorder`, `pin-limit`, `pin-lifecycle`, `pin-search`, `pin-api`, `pin-export`

**Reach it:**

- Right-click or "More actions" on a card → "Pin to top", or `p`. Search `is:pinned`.

**Proved by** `bunx e2e run src/web/pinning.e2e.ts src/journey/03-api.e2e.ts src/journey/04-cli.e2e.ts src/journey/05-mcp.e2e.ts` from `e2e` (Pin from the menu, Reorder, Cap, Lifecycle, API, CLI, MCP).

Preconditions: notes `verify-<run-id> one`, `two`, `three`; a key from `scripts/api-key.ts mint`.

Steps:

- **Reorder.** Drag one pin across another with the mouse, or use the grip on a touch screen. Swiping the card outside the grip scrolls the strip. Escape during drag cancels. Alt+Arrow moves the focused pin and announces its new position. Reload to check the order.
- **Export.** `cards.json` has `isPinned` and `pinPosition`.
- **Clean up.** `teak unpin <id>` each, then delete the run's cards permanently.

**Gotchas:**

- Grid arrow keys don't reach row cards; Tab does.
- Right after pinning, the grid can drop a card a moment before the row shows it.
- A card hidden by `secret` or `hidden` counts toward 12 but isn't shown.

## Folder rules

User docs: [Features → Folder rules](../../../../apps/docs/content/docs/features.mdx#folder-rules).

- `folder-rules-edit`, `folder-rules-tags`, `folder-rules-autofile`, `folder-rules-run-undo`, `folder-rules-guards`, `folder-rules-api`

**Reach it:**

- A folder's "Edit folder" (or sidebar "More for <name>" → "Edit…") → "Add a rule".

**Proved by** `bunx e2e run src/web/folder-rules.e2e.ts` from `e2e` (Tags and undo, Auto-file, Guards).

Preconditions: a local stack with the fake AI (no `bunx wrangler login`), which tags new text cards. **Auto-file** and **Guards** use the `folder-rules` pack, which no seed makes ("Before driving" in [the skill](../SKILL.md#before-driving)): make the folder by hand with the rules the step reads, or report it unreachable.

- **Edit.** "Edit folder" on "Start here" shows no rule fields until "Add a rule". A smart folder's dialog has only Name, Search and Color.

Cleanup: remove the marker chip from "Start here" and Save, undo any open run, delete the focaccia card for good.

**Gotchas:**

- Only changing tags or search runs rules; adding only a tag runs just the tags.
- The count checks your 500 newest cards ("N of your newest cards match" past that).
- Undo lasts 24 hours and only takes back what's still true.
- Real Workers AI picks its own tags, so auto-file results vary.

## Card tiles in the grid

User docs: [Features → Grid](../../../../apps/docs/content/docs/features.mdx#grid).

- `tile-note`, `tile-tasks`, `tile-quote`, `tile-link`, `tile-document`, `tile-media`, `tile-palette`, `tile-audio`, `tile-marks`, `tile-states`, `tile-scroll-stable`, `tile-first-pictures`

**Reach it:**

- Everything, any folder, Favorites, a search, or "Revisit" in the View menu (same tile, unframed). Dark mode follows Settings → Appearance or the system. No density choice.

**Proved by** `bunx e2e run src/web/card-tiles.e2e.ts src/web/grid-layout-stability.e2e.ts` from `e2e` (Seeded types, Scroll without shifts).

*Driving it with the e2e MCP server and the API.*

- **Tasks.** `POST /v1/cards` `{"content":"verify-<run-id>\n\n- [ ] One\n- [ ] Two"}`: click One's box on the tile. It is struck through below Two, no card opens, and `GET` shows `- [ ] Two\n- [x] One`. Its text opens the note. With the card focused by keyboard, open boxes show 1 to 9 and those keys tick them.
- **Processing.** Right after the `POST`: the processing bar, up to a minute.
- **Price.** A read price shows "$…" before the marks; the local stack rarely gets one, so `Card.test.ts` covers the cases.
- **Done and favorite.** `POST /v1/cards/<id>/done` and `PATCH /v1/cards/<id>/favorite` `{"isFavorited":true}`: the footer ends with check and heart.
- **States.** Hover, "Select", focus + ArrowRight, and video hover; screenshot with 18 px around the card (Select sits outside).
- **First pictures.** Fetch `/app/` signed in: the first picture tiles have `loading="eager"` and `fetchpriority="high"`, at most ten and only among the first 20 cards. At 1355×900 every picture on screen is eager and starts loading before the app's scripts run.

**Gotchas:**

- Link images past the first pictures load lazily and cards arrive in batches; scroll and wait before a screenshot.
- Link previews need the stack's Containers (x86-64 Docker or `TEAK_DEV_CONTAINERS=1`); without them links show their address as title.

## Card actions

User docs: [Features → Grid](../../../../apps/docs/content/docs/features.mdx#grid), [Archive](../../../../apps/docs/content/docs/features.mdx#archive), [Trash](../../../../apps/docs/content/docs/features.mdx#trash).

- `card-open`, `card-code-preview`, `card-details-always`, `card-photo-details`, `card-saved-again`, `card-dialog-size`, `card-dialog-media-loading`, `card-audio-length`, `card-dialog-media-resume`, `grid-video-release`, `card-touch`, `card-keyboard-focus`, `card-archive`, `card-trash`, `card-restore`, `card-delete-forever`, `empty-trash`, `edit-link`, `menu-release`, `dialog-escape`, `card-favorite`, `card-bulk`, `trash-bulk`, `card-menu-keys`, `card-dialog-layout`, `card-side-panel`, `card-lightbox`, `card-notes`, `card-tags`, `card-folders`, `card-copy`, `link-image`

**Reach it:**

- `tap` a card ("Text: …", "Link: …", "Quote: …", "Palette: …", "Image: …"), Enter, or `/?card=<id>`; hover buttons or `right_click`; `/archive`, `/trash`.
- Card keys `f`, `e`, `t`, `x`, Delete; dialog keys `o` (⌘↵), `c`, `d`, `n`, `t`.

**Proved by** `bunx e2e run src/web/data-layer.e2e.ts src/web/done-states.e2e.ts src/web/file-code-preview.e2e.ts src/web/trash-delete-forever.e2e.ts src/journey/09-web-product-surfaces.e2e.ts src/journey/09-web-bulk-actions.e2e.ts src/journey/17-empty-trash.e2e.ts src/web/side-panel.e2e.ts src/web/card-menu.e2e.ts src/web/edit-link.e2e.ts src/web/keyboard.e2e.ts` from `e2e` (Source file preview, Favorite, Restore, Delete forever, Empty Trash, Bulk, Done caption, Side panel, Card menu and keys, Link title, Edit link).

Preconditions: signed in, a marked text card ([capture](./web.md#capture), [find](./web.md#find)). Undo anything done to seeded cards.

- **Side panel.** 1440×900, click a tile: the panel (520 px) at the right edge, under the page's header, has the focus, the grid folds to fewer columns and the open tile is ringed. The header spans the panel, and its title, search and buttons don't move. 1280 px: 460 px wide; 1920 px: 600 px; 1024 px: it lies over the library; below 768 px: a sheet.
- **Card over Revisit.** `/?sort=revisit`, press the card: the panel lies over the dimmed deck, whose keys do nothing. Escape closes the card, a second one the deck.
- **Lightbox.** Click an image in an open card: it fills the window. Escape, the picture, "Close" or the dark part closes only the lightbox. A video plays on from the same second, both ways. Once more at 390×844.
- **Card intent.** Hovering a card briefly starts its details request; opening it within five seconds uses that answer.
- **Rapid next.** 25 quick clicks on "Next card": the button never moves and `?card=` lands 25 on.
- **Photo details.** With Pillow, save a JPEG with EXIF Make, Model, ISO, `DateTimeOriginal` 14:30:05 and offset +05:30. Details: the camera, "ISO", and "Taken" "May 17, 2026, 02:30 PM UTC+5:30" in any `timezoneId`; no location.
- **Leave right after typing.** Leave within a second (type button, tag chip, Back): text kept. Reload at once: "Leave site?"; staying saves.
- **Same action, every surface.** Favorite, "Archive" and "Move to Trash" from right-click, the grid key, the dialog and the bulk bar: instant, each with "Undo" where offered, and all agree after reload.
- **Touch.** `viewport: 820×1180, hasTouch: true, isMobile: true`: "More actions" always shown, no "Favorite"/"Open link", no key letters in the menu.
- **Copy image.** With `clipboard-read`/`clipboard-write`, a PNG → "Copy image" or `c`: "Image copied to clipboard", `image/png` on the clipboard.
- **Keyboard focus.** Tab to a card: "Select", "Favorite" and "More actions" show, and `aria-keyshortcuts` lists its keys (fewer when selected, in Trash or pinned).
- **Right-click release.** Press and release the right button in a tile's lower half: the menu stays, nothing runs.
- **Media placeholder.** Delay the file 3 s (`page.route`): `img[data-loading]` pulses (PDF: `[data-slot="media-loading"]`) until loaded.
- **Hover video release.** On `/?type=video`, hover a tile: one `video`; ~2 s after leaving, `document.querySelectorAll("[data-card-id] video")` is empty.

**Gotchas:**

- Scope "More actions" (every card, the dialog and the bulk bar have one).
- Hover buttons are untabbable until hovered; right-click instead.
- The panel takes letter keys at once, while the focus is in it; click into a field before typing. With the focus in the library, the library's keys work instead.
- "Empty Trash" empties the whole account's Trash, hidden and seeded included: never on a shared account without asking. Leave "Old draft I meant to throw away." in Trash.
- The e2e MCP browser runs in UTC; use `timezoneId` for "Taken". `fixture-exif.jpg` isn't decodable; upload a real JPEG.
- Closing a grid-opened card goes Back (from `/settings`, open and close two: one Back lands there); a link-opened card or a search change replaces the URL.

## Opening links

User docs: [Features → Saved copies of pages](../../../../apps/docs/content/docs/features.mdx#saved-copies-of-pages).

A link with an archived copy opens at `/open/<cardId>`, which checks the page: alive or unsure goes on to the original; gone (404, 410, dead domain) shows Teak's copy. A link without a copy opens directly.

- `open-link-route`, `open-check`, `archive-view`, `archive-missing`, `open-unavailable`, `dead-chip`, `gone-mark`

**Reach it:**

- "Open link" on a card, the dialog's title or image, or `/open/<cardId>`.

**Proved by** `bunx e2e run src/web/dead-link.e2e.ts` from `e2e` (Gone, Gone mark, Alive or unsure, No copy).

Preconditions: seed `dead-links` ("Before driving" in [the skill](../SKILL.md#before-driving)); its links point at httpbin.org. On the E2E stack the fetcher only reaches a local server: start one that answers `/status/<code>` (e.g. `bun -e 'Bun.serve({port:4590,fetch:(r)=>new Response(null,{status:Number(new URL(r.url).pathname.split("/")[2])||200})})'`) and seed with `"origin":"http://1.1.1.1/teak-e2e-forward/4590"`. Search `#scenario-dead-links`.

- **Gone.** "Gone: 404" → "Open link": "Opening httpbin.org…", then the bar with the saved date and a frame whose `sandbox` has no `allow-scripts`. Same for "Gone: 410", "Gone: the domain no longer exists" and "Gone, kept as text only" ("Text-only copy").
- **Cached.** Reopening within 6 hours skips "Opening…".
- **Unavailable.** `/open/not-a-card` and the "Gone, in Trash" card: the wordmark, "This card isn’t available.", "Back to Teak", tab "Card not available · Teak".
- **390 px, dark, keyboard.** The bar's buttons are under "More actions"; the frame stays white in dark; Tab reaches the bar first.

**Gotchas:**

- Only clicks check pages; past 30 checks a minute opens go straight to the original.
- Unsure answers (403, 429, 5xx, timeouts, TLS, redirect loops) open the original and aren't cached.
- A 200 "not found" page or a redirect home counts as alive.
- Only the web uses `/open`; signed out it goes through sign-in and back.

## Saved copies of pages

User docs: [Features → Saved copies of pages](../../../../apps/docs/content/docs/features.mdx#saved-copies-of-pages).

- `archive-row`, `archive-retry`, `archive-server`, `archive-extension`, `archive-refresh`, `archive-api`, `archive-object`

**Reach it:**

- A link card's **Details**; the extension (⌥⇧S); **More actions** → "Refresh details".

**Proved by** `bunx e2e run src/web/link-states.e2e.ts` from `e2e` (States).

*Driving it with e2e MCP and the API.*

Preconditions: seed `page-archive-mix` ("Before driving" in [the skill](../SKILL.md#before-driving)) for **States**; the full and text-only cards store no copy, so only their Details row is real. The link-fetch Container (x86-64 Docker or `TEAK_DEV_CONTAINERS=1`) builds every copy, the extension's included: without it, a save keeps retrying and ends "Couldn't save a copy".

- **Live save.** `https://example.com`: Details goes "Saving a copy…" → "Archived copy"; `GET /v1/cards/<id>` and `bun apps/cli/src/index.ts cards get <id> --json` show `archive.kind: "full"`.
- **Snapshot.** gzip a page, `POST /v1/page-snapshots/upload` with `{ "bytes": <gzip size> }`, `PUT` it to `uploadUrl` (`Content-Type: application/gzip`), `POST /v1/cards` with `url` and `pageSnapshotKey`: `archive` appears. 20 MiB + 1 answers `413 PAGE_SNAPSHOT_TOO_LARGE`; another account's key saves without it.
- **Extension.** Signed in ([Browser extension](./apps.md#browser-extension)), fill a search box and a password field, ⌥⇧S. The stored copy (signed file URL; Local Explorer locally) has the search word, not the password.
- **Object.** The signed URL answers `Content-Security-Policy: sandbox; default-src 'none'; …` and `Cross-Origin-Resource-Policy: cross-origin`.
- **Refresh.** `archive.capturedAt` moves forward; the old object is deleted.

**Gotchas:**

- The copy comes after the summary, up to minutes later; a failed copy never fails the card.
- `<img>` at a private address or `file:` becomes a grey box (SSRF policy).
- JavaScript-only pages archive near-empty from the server; Safari's extension sends no page.

## Reader view

User docs: [Features → Read](../../../../apps/docs/content/docs/features.mdx#read).

- `reader-toggle`, `reader-render`, `reader-states`, `reader-extract`, `reader-summary`, `reader-search`, `reader-api`

**Reach it:**

- Open a saved article's card; `R` or **Preview** switches. Search a phrase inside an article.

**Proved by** `bunx e2e run src/web/reader.e2e.ts` from `e2e` (Toggle).

*Driving it with e2e MCP and the API.*

Preconditions: seed `reader-mix` ("Before driving" in [the skill](../SKILL.md#before-driving)); no seed makes `reader-search-1000`. A live article needs the link-fetch Container, which builds the copy and parses the article; `POST /v1/page-snapshots/upload` ([Saved copies of pages](./web.md#saved-copies-of-pages)) avoids reaching the page itself.

Steps:

- **States.** In `#scenario-reader`: "The patient garden: a long read" opens on Read with images, a table that scrolls inside itself at 390 px, code and a quote; it shows Read with "Loading the article" lines from the first draw, never the preview first; "Garden hose, 25 m" has no toggle; "An article still being prepared" shows "Preparing the article…"; "An article that couldn't be prepared" shows "Couldn't prepare this article." with **Try again**; "A page too long to keep whole" ends "Article shortened to fit."; the Arabic article reads right to left.
- **No page controls.** With the link fetcher, save `https://en.wikipedia.org/wiki/Bauhaus`: no "[edit]" in Read or `?kind=article`.
- **Search.** `lantern137` matches article text only.
- **API.** `GET /v1/cards/<id>/content?kind=article` returns `kind: "article"` with `https://…/article-image/…` URLs; without `kind` an article card answers `404 NO_CONTENT`; `?kind=video` is `400 INVALID_INPUT`. `bun apps/cli/src/index.ts cards content <id> --kind article` prints it.
- **Wiki articles.** To test new extraction undeployed, run `parseArticle` (`src/pageArchive/articleParse.ts`) then `settleArticle` on the saved copy and serve the result with `scripts/api-faults.cjs` `rewriteQuery` and `page.route`. Older articles keep their Markdown until **Refresh details**.

**Gotchas:**

- The article comes after the saved copy: allow a minute or more.
- `reader-search-1000` has no stored Markdown, so Read fails to load; it's for search.
- Without `kind`, the content API never returns an article.

## Highlights

User docs: [Features → Highlights](../../../../apps/docs/content/docs/features.mdx#highlights).

- `highlight-create`, `highlight-touch`, `highlight-note`, `highlight-merge`, `highlight-limits`, `highlight-panel`, `reading-time`, `highlight-freeze`, `highlight-import`, `highlight-api`

**Reach it:**

- A saved article on **Read** → select → **Highlight** or `H`.
- Settings → Import & export → Instapaper or Omnivore.

**Proved by** `bunx e2e run src/web/highlights.e2e.ts src/journey/03-api.e2e.ts src/journey/04-cli.e2e.ts` from `e2e` (Make one, Note, API and CLI).

*Driving it with e2e MCP and the API.*

Preconditions: seed `reader-mix` ("Before driving" in [the skill](../SKILL.md#before-driving)) and wait for `article.wordCount` in `GET /v1/cards?q=%23scenario-reader&include=metadata`. No seed makes the `highlights-mix` pack: make highlights by hand or report the step unreachable. Import fixtures: `e2e/src/web/import-fixtures/instapaper-highlights.csv` (49 selections) and `omnivore-highlights.zip`.

Steps:

- **Merge.** In the news story (12 highlights), select across two: one merged, count down by one.
- **Cap.** In "The patient garden: a long read" (200), **Highlight** is disabled: "This card has 200 highlights, the most it can hold".
- **Panel.** Tab to an item, Enter: Read scrolls and flashes it. "A sentence that is in no article at all" shows "Not found in the saved article".
- **Freeze.** On "Episode 12: The patient garden, with show notes", `archive.capturedAt` and `article` are unchanged after **Refresh details**; `PATCH /v1/cards/<id>` with a new `url` answers `409 CONFLICT`.
- **Touch.** At 390 px: bottom bar and sheet.
- **Import.** `instapaper-highlights.csv`: each panel says "Waiting for the article…" (forever locally, with no link fetcher).

**Gotchas:**

- Painting needs the CSS Custom Highlight API; without it highlights are only listed.
- API offsets index the reader's whitespace-collapsed text.
- Highlights aren't searched; native apps don't show them.

## Link transcripts and video facts

User docs: [Features → AI enrichment](../../../../apps/docs/content/docs/features.mdx#ai-enrichment).

- `transcript-vimeo`, `transcript-podcast`, `transcript-search`, `video-facts`, `transcript-refresh`

**Reach it:**

- Save a Vimeo or episode link, then search a phrase from it or open the card; "More" → "Refresh details".

**Proved by** `bunx e2e run src/web/link-states.e2e.ts` from `e2e` (Spoken phrase, YouTube facts).

Preconditions: seed `link-transcripts` ("Before driving" in [the skill](../SKILL.md#before-driving)) for the seeded steps; search `#scenario-link-transcripts`. Live saves need the link-fetch and media Containers (x86-64 Docker or `TEAK_DEV_CONTAINERS=1` locally); Whisper is fake without `bunx wrangler login`.

- **Live Vimeo.** Save `https://vimeo.com/76979871`; "how to make your videos" finds it; `GET /v1/cards/<id>` has `aiTranscript`, and `bun apps/cli/src/index.ts content <id>` prints it with `kind: "transcript"`.
- **Live podcast.** Save an Apple Podcasts episode (`…/id<show>?i=<episode>`): within minutes `aiTranscript` appears and the summary changes; logs show `podcast transcript` with `transcribed: true` or a reason (`no_enclosure`, `too_large`, `rate_limited`, `no_speech`, …).

**Gotchas:**

- YouTube serves servers no captions.
- Podcast transcripts arrive after the card looks done, with no spinner.
- Without a domain rule, `/episodes/<slug>` pages count as episodes only with `og:audio`; seeded episodes use `/podcast/` paths.
- Keyword search can't match a long CJK run (one word); meaning search may. Judge by the expected card.
- 20 episodes an hour per account; past that, "Refresh details" later.

## Import

User docs: [Import](../../../../apps/docs/content/docs/%28data%29/import.mdx).

- `import-picker`, `import-csv`, `import-csv-missing-url`, `import-csv-malformed`, `import-links`, `import-report`, `import-last`, `import-duplicates`, `import-archive-partial`

**Reach it:**

- Settings → "Import & export" (`/settings/data`) → "Start import" opens the dialog with the source and the file; or the palette's "Import".

**Proved by** `bunx e2e run src/web/import-csv.e2e.ts src/web/import-teak-archive.e2e.ts` from `e2e` (Import a CSV, Missing url column, Teak archive fixture).

Preconditions: no import running. Fixtures in `e2e/src/web/import-fixtures/` (upload paths relative to `e2e`): `full.csv`, `aliases.csv`, `no-url.csv`, `variants.csv`, `unsafe-urls.csv`, `semicolon.csv`, `unclosed-quote.csv`. Edge-case files, `links.txt` among them, are in `apps/backend/src/workflows/import/sources/fixtures/`.

Steps:

- **Duplicates and the report.** `variants.csv`: "1 created, 2 skipped"; again: "0 created, 3 skipped". `unsafe-urls.csv`: "1 created", "3 failed", each row with its reason.

- **Teak archive with one bad file.** On a fresh emulator user ([sign-in](./web.md#sign-in-and-sign-out)): "Start import", pick "Teak archive" in the dialog, set `broken.zip` on `input[type=file][accept=".zip"]`, "Start import": exactly 1 failed, "<marker>-c.png" ("This file couldn't be imported from the archive. Upload it on its own."); the others import with images.
- **Text file of links.** `links.txt`: "3 created, 0 skipped, 1 failed", the third titled "Third | with a pipe"; "not a link line" with "Line 6 isn't a link". A file or CSV with `example.com/<marker>` saves `https://example.com/<marker>`.
- **Clean up.** Trash imported cards and folders ("Work / Design", "Reading", "Projects / Teak"), delete the fresh account, and delete the marked images forever.

**Gotchas:**

- Rows count like a spreadsheet (header is row 1).
- Free plan stops at 200 cards and slows after 30: use an account with room.
- The cause of an extraction failure is in the backend log as `[workflows/import] file extraction failed` with its `failureClass`, locally in `.agents/.state/stack.log`.

## Export

User docs: [Export](../../../../apps/docs/content/docs/%28data%29/export.mdx).

- `export-start`, `export-progress`, `export-ready`, `export-quota`

**Reach it:**

- Settings → "Import & export" (`/settings/data`) → "Export", or the palette's "Export".

**Proved by** `bunx e2e run src/web/export.e2e.ts src/journey/15-background-work.e2e.ts` from `e2e` (Ready).

Precondition: signed in ([sign-in](./web.md#sign-in-and-sign-out)) on a fresh local-stack account; an export uses the account's week.

Steps:

- **Double-click.** Two `tap`s on "Start export" within a second: "Export started. …", "Cancel export", "Preparing your export…" or "Snapshotting your cards"; no "Export canceled.".
- **Cancel still works.** After two seconds, "Cancel export": "Export canceled."

**Gotchas:**

- The week counts from the start, so "Next export available" can precede "available until".
- A canceled export still uses the week.
- The countdown refreshes every 30 seconds.

## Docs site

- `docs-sidebar`, `docs-images`, `docs-related`, `docs-page`, `docs-agent-visibility`, `docs-header`, `docs-links`, `docs-blog`

**Reach it:**

- Locally: `bun run dev docs` (or `bun run --cwd apps/docs dev`), then `<docsOrigin>/docs` (the `docs` port from `bun run dev --status`).
- Production: `https://teakvault.com/docs`, served by the `teak-frontend` Worker, which Workers Builds deploys on each push to `main`.
- Markdown: e.g. `/docs/testing.md`.
- Built site: `bun run --cwd apps/docs build:site`, then `bunx blume preview` in `apps/docs`.

**Proved by** `bunx e2e run src/docs/crawl.e2e.ts src/docs/pages.e2e.ts src/docs/meta.e2e.ts` from `e2e` (Links).

Precondition: the docs dev server answers `200` at `/docs`.

- **Page.** Heading = `title`, description shown, "On this page" lists the H2s. Dark (`colorScheme: "dark"`) and 390px: `document.documentElement.scrollWidth` ≤ window width; wide tables scroll in their box.
- **Images.** `/docs/architecture`: an `img` under the first paragraph; `tap` enlarges it.
- **Agent text.** `/docs/testing` has no "Notes for agents"; `curl -s <docsOrigin>/docs/testing.md | grep "Notes for agents"` finds it.
- **Header.** `/docs/testing` and `/`: "Login", "Register", no visible "Open Teak". With cookie `teak_session_hint=1`, after reload only "Open Teak". Never all three.
- **Blog.** `<docsOrigin>/blog`: cards newest first. A post: cover and byline above the title, no sidebar, two **Related pages**. `/blog/rss.xml` (build or preview) lists posts. 390px: one column.
- **Hosting.** After a deploy: `/docs/api` 200 with `strict-transport-security`, `x-frame-options: DENY` and `access-control-allow-origin: *` once each; `/docs/api/` 307 to `/docs/api`; `https://www.teakvault.com/pricing` 308 to the apex; `/docs/skills` 301 to `/docs/ai-agents`.
- **Markdown negotiation.** On a production web build (`bun run build`, then `bunx vite preview` in `apps/web`), with `Accept: text/markdown`: `/__markdown/docs/testing` 200 as `text/markdown`, `vary: accept`; `/__markdown/no-such-page` 404 with Markdown; `/__markdown/pricing` 406. `/docs/testing`: HTML. On production a Cloudflare rule adds the prefix, so ask for `/docs/testing`.

**Gotchas:**

- In a shallow clone, `blume validate --strict` (and the pre-commit hook) fails with `BLUME_SHALLOW_GIT_HISTORY` for a new or moved page; run `git fetch --unshallow origin` once.
- The build refuses while the dev server runs: stop it, or `blume build --isolated`.
- The dev server doesn't serve `llms.txt` or `llms-full.txt`; use a build (`apps/docs/dist`) or preview.
- Group folders like `(open-source)` add no URL segment; renaming a file changes its URL, so add a redirect in `blume.config.ts`.
- `/api` and `/mcp` on the docs dev server proxy to `TEAK_DEV_API_URL` (the backend's `/api`; [api-cli-mcp](./backend.md#api-cli-and-mcp)).
