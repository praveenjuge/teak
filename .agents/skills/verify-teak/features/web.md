# Web app

## Sign in and sign out

A signed-out visitor to any app route signs in with email and password on Teak's hosted WorkOS page and lands back in their library. A signed-in visitor goes from a sign-in or sign-up link straight into the app, and teakvault.com shows them "Open Teak". Signing out from Settings or the command palette returns to the hosted sign-in page.

- `auth-redirect`, `auth-sign-in`, `auth-return`, `auth-signed-in-entry`, `app-loading-frame`, `auth-site-hint`, `auth-sign-out-settings`, `auth-sign-out-palette`, `auth-first-sign-in`, `auth-first-paint`

**Reach it:**

- Any app URL or `/sign-in` signed out; Settings → "Sign out" or Ctrl+K → "sign out"; teakvault.com's header (locally `bun run --cwd apps/docs build:site`, then `bunx blume preview` in `apps/docs`).

**Proved by** `bunx e2e run src/web/sign-in-entry.e2e.ts src/journey/07-account-lifecycle.e2e.ts src/web/data-layer.e2e.ts` from `packages/tests` (Redirect, Sign in, Deep link, Sign out (Settings), Signed-in entry, First paint).

Preconditions: `open_session` starts signed out; credentials are `account.email` and `account.password` in `.agents/.state/stack.json`.

- **Missing page.** With a saved locale and theme, open `/does-not-exist` and `/settings/unknown`. Expect a localized 404 with the saved theme and a working home link even before app scripts run.
- **Site hint.** `teak_session_hint=1` is set on sign-in and cleared on sign-out. On the built site with it: "Open Teak", no "Login" or "Register".
- **Missing card.** Follow a link to a missing test card. Check for a single "Card not found" notification, no open dialog and a return to the library. The notification disappears after four seconds with the pointer away.
- **Search and empty views.** `/?q=<word>` and an empty `/archive` log neither "Switched to client rendering because the server rendering errored" nor "Hydration failed"; with `/assets/**.js` blocked, `/archive` shows "Nothing archived. Archive a card to keep it out of your library.".
- **Early input.** Six reloads of `/`: after `html[data-hydrated]`, fill "Search everything" at once; 3 s later it's kept. Load again, wait 12 s, then click the box and type: the page answers at once (stale folders read again on focus).
- **Page token.** The library's first reads use the access token the page was rendered with. The page asks `POST /app/session/token` for a new one shortly before it ends, on coming back to the tab if it is due by then, or when the backend refuses it, and only then gives up on the session.
- **Loading frame.** Serve the HTML burst with `data-slot="app-loading-shell"` with `/assets/**.js` blocked: sidebar, header, search, placeholders, no spinner (48 px rail with `sidebar_state=false`). With cards in the HTML, their first CSS grid and the interactive masonry use the same tile elements. The first batch renders each card once.
- **Slow session check.** After a warm load, hang API calls with ``context.route(`${apiOrigin}/v1/**`, () => {})`` and reload: the grid stays 12 s, no "We couldn't check your session."
- **Signed out elsewhere.** End the session with `POST <emulatorOrigin>/user_management/sessions/revoke` (`session_id` from `GET <emulatorOrigin>/user_management/users/<id>/sessions`), then move the page's `Date.now` past the token's end and focus the window: one `POST /app/session/token` answers 200 `{"token":null}`, the page says "Please sign in again.", and "Sign in" opens the emulator.
- **Sign out (palette).** Control+k, "sign out", Enter: the emulator page.

**First sign-in** (local stacks):

- `POST <emulatorOrigin>/user_management/users` with `Authorization: Bearer sk_test_default` and `{"email":"dev+verify-<run-id>@example.org","email_verified":true,"first_name":"Verify","last_name":"Run","password":"…"}`.
- `sqlite3 "file:<D1 file>?immutable=1" "SELECT email, email_verified, name FROM users WHERE workos_user_id = '<id>'"` prints nothing ([backend](./backend.md#backend) has the D1 file).
- Sign in: `/` opens within seconds; the query now prints the address, `1`, "Verify Run". Delete the account from Settings → Security.

**Gotchas:**

- Hosted WorkOS says "Continue with email" and "Sign in"; the emulator says "Continue". Never use its social sign-in links.
- "Verify your email" means the wrong account.
- On `127.0.0.1` set the hint cookie by hand.
- Make new accounts only on a local stack (`src/journey/01-signup.e2e.ts`).
- Assert the emulator's "Email" after sign-out, not a toast.
- Security's device sign-outs end sessions, other runs' included.
- "Please sign in again.", "We couldn't check your session", 503 "Sign-in is temporarily unavailable" or 400 "Invalid sign-in origin.": reopen the session, run the doctor, read `.agents/.state/stack.log`.

## Settings

Settings is pages under `/settings`: **Account** (`/settings`), **Plan** (`/settings/plan`), **Appearance** (`/settings/appearance`), **Integrations** (`/settings/integrations`), **Security** (`/settings/security`) and **Import & export** (`/settings/data`), each rows of name and control. API keys are created, shown once, and revoked on Integrations.

- `settings-open`, `settings-account`, `settings-overview`, `settings-nav`, `app-shell-skip`, `focus-ring`, `settings-shortcut`, `settings-theme`, `settings-devices`, `settings-data-scope`, `settings-apps`, `settings-api-key-create`, `settings-api-key-revoke`, `settings-api-key-regenerate`, `settings-plan`, `settings-delete-account`, `settings-legacy-link`, `not-found`

**Reach it:**

- Sidebar "Settings", `G` `S`, or `/settings`; any "Upgrade" lands on `/settings/plan`; Security → "Delete your account".

**Proved by** `bunx e2e run src/web/settings-account.e2e.ts src/web/settings-navigation.e2e.ts src/web/settings-theme.e2e.ts src/web/composer-and-settings.e2e.ts src/web/command-palette.e2e.ts src/web/errors-pages.e2e.ts` from `packages/tests` (Navigate, Theme, Devices, Plan, Delete account (don't), Old links, Not found).

Preconditions: signed in ([sign-in](./web.md#sign-in-and-sign-out)); no key named for this run (at most 10 active keys).

- **Open.** Title "Settings · Teak", page "Account", "Signed in as" with name and email, "Sign out". At 390 px "All settings" replaces "Settings pages".
- **Account.** Free: "Upgrade to Pro" → `/settings/plan`; Pro: badge "Pro". "Cards used": "N of 200 cards", "M cards left" (Pro: "N cards saved, with no limit."). "Keyboard shortcuts" opens its dialog; Escape returns focus. "Docs", "Changelog", "Help", "Version".
- **Card and folder dialogs.** Open a test link, edit its address, check invalid URL feedback and dismiss. Check focus returns to Edit link. In New folder check name focus, then cancel. In Tags open and dismiss rename, merge and delete without applying changes.
- **Nested confirmations.** Open a test card in Trash and choose Delete forever. Cancel should have focus. Escape closes only the confirmation and restores focus to the card’s delete button.
- **Settings subpages.** Follow each desktop Settings link and check that only the active link has `aria-current="page"` in the navigation. Reload Plan and check the current plan. On Integrations check the email switch and API key controls. On Security open the delete dialog and verify its action is disabled. Dismiss with Escape, check focus returns, then reopen and cancel. Never submit. On Import & export choose CSV, check the hint and restore Bookmarks without selecting a file.
- **Account and language.** Reload Account and check for a single profile and usage meter. Open Appearance, expand Language with the keyboard and dismiss with Escape. Check that focus returns to the trigger and the language stays the same.
- **Theme.** Open Appearance, use the keyboard to choose Dark, and check that the selected button keeps focus. Reload, check the dark theme, and restore the previous choice.
- **Back keeps the library's place.** At 1280×500 on `/`, `window.scrollTo(0, 600)`, open Settings, `back`: `window.scrollY` is 600 once cards load (poll 5 s). Then scroll past 90 cards, open Favorites, `back`: the same cards show.
- **Restored cards.** Unarchive a card on Archive, or restore one on Trash, wait 2 s, open Everything: it shows without a reload.
- **Data per page.** With `injectFaults(page, { observe })` (`.agents/skills/verify-teak/scripts/api-faults.cjs`): Plan and Appearance call none of `GET /v1/sessions`, `GET /v1/api-keys`, `GET /v1/exports/latest`; Integrations, Security and Import & export one each; Account all three; revisiting Security doesn't ask again.
- **Devices on first paint.** A page load of `/settings/security` comes from the server with the device rows ("This device"), not "Loading devices…"; a `layout-shift` PerformanceObserver added before navigation sums under 0.01 at 390×844 and 1280×800.
- **Apps.** "Chrome", "Firefox", "iPhone & Mac", "Android", "Raycast" and "All apps" (teakvault.com/apps).
- **Create a key.** Empty: "No API keys yet. Create one to use the API, the CLI or an MCP client." Clicking "Name for a new key (optional)" focuses the field; `type` "verify-teak run", Enter: "API key created. Copy it now; it is only shown once.", "New API key" and "Copy", and "verify-teak run" over `teakapi_secret_live_<prefix>_••••••••`. Never copy the key out.
- **Regenerate.** "Regenerate …" → "Regenerate key": "API key regenerated. Copy the new key now."
- **Revoke.** With two new keys shown, revoke the older: "Revoke this API key?" (Escape keeps it), then "Revoke key": "API key revoked.", focus on the next "Revoke …" ("Create key" if none), the newer reveal stays. "Revoke all keys" → "Revoke all API keys?": Cancel; never confirm on the shared account.
- **Revoked key stops.** `bun .agents/skills/verify-teak/scripts/api-key.ts mint` (listed "verify-teak"), `check` → 200; revoke it in the list: `check` → 401 within 15 s; `revoke` clears the file. Revoke every key the run made.
- **Back from checkout.** `/settings/plan?checkout=success`: free shows "Finishing your upgrade. This takes a few seconds."; Pro shows "Welcome to Pro!" and drops the param. Real checkout needs Polar (not local).
- **Focus.** Tab on `/settings`: "Skip to content"; Enter, Tab: "Sign out", URL unchanged. The ring shows at once on "Upgrade to Pro" (light and dark).
- **Red text.** At 390 px dark, the footer's "@praveenjuge" and Integrations' "API docs" compute `oklch(0.7 0.18 25)` while "Upgrade to Pro" keeps its `oklch(0.58 0.22 27)` fill; light mode keeps `oklch(0.58 0.22 27)` for both. axe `color-contrast` (`node_modules/axe-core/axe.min.js`, a context with `bypassCSP: true`) finds nothing on Settings in either theme.
- **Phone.** 390 px German: summaries wrap, never "…"; the email breaks only before `@`.

**Gotchas:**

- Key, device and app actions run only on their dialog's confirm; "Revoke all keys" kills other recipes' keys too.
- Wait for the status before reading "New API key".
- Screenshots after "Create key" show the full key: keep them out of PRs or revoke first.
- Unnamed keys are "Default API key", hidden in the list.
- "Sign out other devices" does 20 per press; "Sign out <device> (this device)" ends this session.
- Create and regenerate share five a minute ("Too many API keys created. Try again in a minute.").

## Language

User docs: [Features → Language](../../../../apps/docs/content/docs/features.mdx#language).

- `language-row`, `language-switch`, `language-persist`, `language-formats`, `language-errors`, `language-pseudo`, `language-api`, `language-sign-out`, `apple-language`, `android-language`

**Reach it:**

- Settings → Appearance → "Language"; `?__locale=en-XA` in development.
- Apple: Settings → Language (Mac: General → Language), or the system's per-app language. Android: Settings → Appearance → Language, or system Settings → Apps → Teak Dev → Language.

**Proved by** `bunx e2e run src/web/language.e2e.ts src/web/i18n-pseudo.e2e.ts` from `packages/tests` (Switch, Pseudo-locale).

Preconditions: start in English.

Steps:

- **Row.** Listbox "Language": eight options with `lang`, e.g. "简体中文 Chinese (Simplified)"; in Deutsch "Français Französisch".
- **Undo.** Switch to "日本語", undo: back to German.
- **Persistence.** `GET $SITE/v1/me`: `"locale":"de"`. `bun apps/cli/src/index.ts whoami`: "Language: Deutsch".
- **Account wins.** With the account German, `document.cookie = "teak-locale=ja; path=/"` and reload: German within a second, cookie `teak-locale=de`.
- **Formats.** Select one card, then two: "1 Karte ausgewählt", "2 Karten ausgewählt". Link dates read "24. Okt. 2026". `is:fav type:image` still works.
- **Errors.** A folder with a 301-character name: German length error.
- **Every language.** Screenshot all eight on `/`, a card dialog and Settings at 390 and 1440 px.
- **Sign-out.** In Deutsch, sign out: no `teak-locale` cookie; sign in: German.
- **Apple.** As in [apple](./apps.md#apple-app-iphone-ipad-mac): Language → Deutsch turns every screen German with "Rückgängig"; `/v1/me` reads `"de"`. The web on 日本語: the app follows within seconds. iOS per-app Français: relaunches French, `/v1/me` reads `"fr"`.
- **Android.** As in [android](./apps.md#android-app): Language → Deutsch with a "Rückgängig" snackbar; `/v1/me` `"de"`; the app follows a web change. `adb shell am start -a android.settings.APP_LOCALE_SETTINGS -d package:com.praveenjuge.teak.debug` → Français: reopened, French, `/v1/me` `"fr"`.
- **Clean up.** Language → English; `/v1/me` says `"locale":"en"`.

**Gotchas:**

- Production ignores the pseudo-locale; it's never saved, so the select shows English.
- Server-made text stays English: link facts, bylines, prices, import errors, connection names, and the API, MCP and CLI.
- Signed in, native apps use the account's language (English if never chosen); signed out, the device's.
- The Mac Debug app shares `com.praveenjuge.teak` with an installed Teak: afterwards `defaults delete com.praveenjuge.teak` `AppleLanguages`, `teak.language.applied` and `teak.language.pending`, and `PlistBuddy -c "Delete :teak.language"` on the `group.com.praveenjuge.teak` container's plist.
- To set the account's language directly: `PATCH <apiOrigin>/v1/me` with `{"locale":"de"}` and a session token (`scripts/api-key.ts session`, or Apple's `TEAK_UI_TEST_SESSION`).
- Apple system controls switch only after a relaunch.

## Installed web app

User docs: [Features → Install the web app](../../../../apps/docs/content/docs/features.mdx#install-the-web-app).

- `web-install-manifest`, `web-install-worker`, `web-install-share-text`, `web-install-share-files`, `web-install-share-fallback`, `web-install-signed-out`

**Reach it:**

- Chrome or Edge: **Install Teak**; Safari: **File → Add to Dock**; iPhone: **Share → Add to Home Screen**. Android Chrome or ChromeOS: **Share** → **Teak**.

**Proved by** `bunx e2e run src/web/install.e2e.ts` from `packages/tests`.

*Driving it with the e2e runner and curl.*

- `bunx e2e run src/web/install.e2e.ts` from `packages/tests`: manifest and icons, a text-and-PNG share (composer filled, URL cleaned, reload asks again, "Save", image card saved) and a signed-out share. `--video on` records to `.e2e/chromium/results/`.
- `curl -sI <web>/sw.js` shows the worker's headers; `curl -s -i -X POST -F text=hi -F files=@<png> <web>/share` shows the fallback's 303 to `/?compose=1&text=hi&share=missing`.
- A real share sheet needs an Android emulator with Chrome and HTTPS.

**Gotchas:**

- The Claude desktop app's browser doesn't register service workers; use the e2e runner's Chromium.
- Wait for `navigator.serviceWorker.controller` before posting a share.
- A form posted to `/share` from another origin still hits the worker.

## Errors and resilience

User docs: [Features → Saving while offline or when a save fails](../../../../apps/docs/content/docs/features.mdx#saving-while-offline-or-when-a-save-fails).

When a read or save fails or the connection drops, Teak says what happened where it happened and keeps what the person made: errors stay inside the app, an unsaved recording stays in its dialog, images retry with a fresh link, and failed deletes, sign-outs and going offline are reported.

- `errors-page`, `errors-sidebar-folders`, `errors-tags-summary`, `errors-recording-save`, `errors-media-refresh`, `errors-bulk-delete-forever`, `errors-sign-out`, `errors-offline`, `errors-theme-toggle`, `errors-delete-account`

**Reach it:**

- Any library page, `/tags`, Settings, the sidebar's Folders. "New" → "Record audio" (`R`). Link tiles and media dialogs. `/trash` → "Delete forever". Ctrl+K "Sign out", "Toggle theme". Offline. Settings → Account → "Delete account".

**Proved by** `bunx e2e run src/web/errors-reads.e2e.ts src/web/offline.e2e.ts` from `packages/tests` (Page, Tags summary, Offline).

*Driving it with Playwright.*

`scripts/api-faults.cjs` fails or rewrites chosen `/v1` requests of one page; `page.route` fails images. Sign in first and save `storageState`.

- **Folders.** `failQuery: (n) => n === "GET /v1/folders"`: "Couldn't load your folders." with "Try again".
- **Recording.** Chromium with `--use-fake-ui-for-media-stream --use-fake-device-for-media-stream`, mic allowed; `failRequest: (n) => n === "POST /v1/uploads"`. `r`, 2 s, "Stop and Save": "Saving recording…" with "Download" (`recording_<time>.webm` or `.m4a`), then "Couldn't save the recording. Try again, or download it to keep it." with "Discard", "Download", "Try again"; nothing saved.
- **Link image.** "Tomato soup" preview (`link-preview-image%2F`) → 404, `failRequest: (n) => n.startsWith("POST /v1/cards/") && n.endsWith("/media-url")`; search `tomato`: screenshot shown, no page error.
- **Picture after a lost refresh.** "Coral lily"'s grid image → 403 unless `teak_retry`, the first `/media-url` request aborted: `/?q=lily` shows the plain color, then the picture about 1 s later. With every request aborted it stays the plain color, never the browser's broken picture; a 400 answer is asked once.
- **Dialog image.** "Coral lily"'s first `/detail/` image → 403, `teak_retry` passes: `/?card=<id>` loads from `teak_retry`.
- **Bulk delete forever.** Two trashed marked notes; `failRequest: (n, args) => n === "DELETE /v1/cards/<first id>" && args.permanent === "true"`; `/trash?q=<marker>`, select both, "Delete forever": "1 card selected". Delete both via the API.
- **Sign out.** `page.route` `abort()`s POSTs with a `next-action` header; palette "Sign out": "Failed to sign out. Please try again.", still on `/`.
- **Theme toggle.** `colorScheme: "light"`, System: "Toggle theme" twice; `localStorage.theme` `dark`, then `system`.

**Gotchas:**

- Inject faults before the first navigation; the browser rereads what the server render read on mount, so faults still show.
- Playwright's WebKit allows clipboard writes after an await; `hooks/__tests__/useCardClipboard.test.ts` covers image copy.
- If the route misses, the sign-out check really signs out; sign in again.
- Don't delete the stack's dev account; `lib/__tests__/accountDeletion.test.ts` and `components/settings/__tests__/DeleteAccount.test.ts` cover deletion.

## Capture

User docs: [Features → Card types](../../../../apps/docs/content/docs/features.mdx#card-types), [Saving](../../../../apps/docs/content/docs/features.mdx#saving).

- `capture-text`, `capture-link`, `capture-quote`, `capture-palette`, `capture-resave`, `capture-paste-links`, `capture-focus`, `capture-upload`, `capture-audio`, `capture-draft`, `capture-new-menu`, `capture-narrow`, `capture-composer-focus`, `capture-composer-search`

**Reach it:**

- Textbox "Markdown content" at the top of `/`; `N` focuses it (elsewhere `/?compose=1`), `U` uploads, `R` records.
- Sidebar "New" ("+" when collapsed); phones: the header's "+" "New" (not on Trash).
- Ctrl+K: "New note", "Upload files".

**Proved by** `bunx e2e run src/web/markdown-editor-blocks.e2e.ts src/web/focus-mode.e2e.ts src/web/paste-links.e2e.ts src/web/upload-files.e2e.ts src/web/markdown-editor-drafts.e2e.ts src/web/record-audio.e2e.ts` from `packages/tests` (Text, Link, Focus editor).

Preconditions: signed in on `/` ([sign-in](./web.md#sign-in-and-sign-out)), grid loaded, no card with this run's marker.

- **Save a link again.** Again or `http://www.example.com/?verify-<run-id>&utm_source=x`: "Already in Teak · Moved to the top" with "Open", still one card, first. Archived: "Already in Teak · Moved back from Archive". Trashed: nothing saved, text kept, "This link is in Trash" → "Restore": "Restored from Trash · Moved to the top".
- **Paste a list of links.** Paste (`ClipboardEvent` `text/plain`, like `pasteMarkdown` in `packages/tests/src/web/editor-library.ts`) `https://example.com/verify-<run-id>/1` … `/12`: "Save 12 links" (101+: "Save first 100 links") → "Saving links · 8 of 12" → "Saved 12 links". One known of three: "Saved 2 links · 1 already in Teak, moved to the top". The network log shows `POST /v1/link-pastes` (202 `{ id }`), then `GET /v1/link-pastes/<id>` every few seconds until `status` isn't `running`. `/a`, `/b`, `/a`: "Save 2 links". During a save: "Still saving your last links. Try again in a moment." Make the `paste-links` pack's 195 cards by hand (no seed makes it) and paste its ten plus five new: "Saved … of … links · You've reached 200 cards" with "Upgrade".
- **Link inside a sentence.** `Read verify-<run-id> (https://example.com/?verify-<run-id>-s).`: "Open link" opens `https://example.com/?verify-<run-id>-s`; the card reads "Read verify-<run-id>.".
- **Characters.** `verify-<run-id> 3 < 5 & 7 > 2 <b>not bold</b>` reads exactly that.
- **Quote.** `"verify-<run-id> quote"`: "Quote: verify-<run-id> quote", dialog "Quote".
- **Blockquote.** `> verify-<run-id> a quote` (no type sent; the AI may make it a quote): once "Quote: …", tile and dialog read "verify-<run-id> a quote" without the `>`. `> a` then `> b` lose both markers.
- **Palette.** `#2050D0 #F4A261 verify-<run-id>`: "Text: …", then "Palette: …" within 30 s. One code beside words stays text unless the note says "palette".
- **Draft.** Type "verify-<run-id> draft", reload: kept (localStorage `teak:composer-draft:<user id>`; if unstorable, closing the tab asks). Save, reload: empty. With a draft kept, reload with scripts slowed (`page.route` on `/assets/*.js`) and type before the page is live: both texts stay, and the caret stays where you clicked when the full editor takes over.
- **Esc.** Escape leaves the composer with text kept; "x" or "/" then runs its shortcut. An open slash or `[[` menu closes first.
- **New menu.** "New": "Note or link", "Upload files", "Record audio" with N, U, R (`exact: false`). Press Escape and check focus returns to New. Reopen and press N to start composing. Close the composer, then press "r" with nothing focused: "Recording audio"; `?` lists R under "Anywhere".
- **Phones and narrow windows.** 740 × 900: "u" opens the chooser (`filechooser`), "r" the recorder; Ctrl+K option "Upload files" (tap, not Enter). `devices['iPhone 13']`: header "Search", "View", "New", no key letters. `/?q=design`: no composer, first card at the top of the grid.
- **Upload.** Drive the chooser over CDP ("Cloud sessions in detail", `apps/docs/content/docs/(open-source)/development.mdx`); `e2e` `upload` finds no input. "Uploading…", "File uploaded" ("Uploaded <n> files"), an "Image:" / "Video:" / "Audio:" / "Document:" card; `accept` has no `*/*`. Three good files, `x-empty.txt` and a `.exe`: "Uploaded 3 of 5 files. Empty file, nothing to save: x-empty.txt. Teak can't save this type of file: <name>.exe."; over three of a kind: "a, b, c, and 2 more".
- **Wrong ending.** Upload a WebP named `verify-<run-id>.jpg`: "File uploaded", and the card is `verify-<run-id>.webp` with a thumbnail. Over the API: `POST /v1/uploads`, `PUT` the bytes to its `uploadUrl`, then `POST /v1/cards` with its `fileKey`.
- **Odd system types.** `POST /v1/uploads` with `design.fig` as `application/x-xfig`, `rows.csv` as `text/comma-separated-values` or `memo.m4a` as `audio/mpeg` (Linux and Android names): taken by the file name. `photo.png` as `video/mp4`: `400 TYPE_MISMATCH`.
- **Audio preview.** Upload an eight-second WAV, open the card, press Play and check that time advances. Pause and press End on Seek to reach the last second. Covered by `audio-preview.e2e.ts`.
- **File links.** Open an uploaded video and audio card and play it: the network log shows the file's `files.<host>/…/stored/file/…` link answer `Range: bytes=0-` with 206 and `Content-Range: bytes 0-<size-1>/<size>`. On that signed link: HEAD gives 200 with `Accept-Ranges`, `Content-Length` and `ETag`; `Range: bytes=10-19` → 206, 10 bytes; `bytes=-5` → the last 5; past the end → 416 `bytes */<size>` (production R2 only; Miniflare answers 206 with the whole file); `If-None-Match: <etag>` → 304, before and after a full GET fills the edge cache. An export's signed ZIP link answers the same. A browser reload doesn't send `If-None-Match` for media, so send it yourself (`packages/tests/src/journey/03-api.e2e.ts` has the local check).
- **Instant upload card.** In the library's own view, a picked, dropped or pasted file shows a disabled card at once (an `Image: <name>` card with a `blob:` preview for pictures) with a progressbar "Uploading <n>%"; the real card replaces it when the upload ends. Delay the file's `PUT` with a route to see it. Abort the `PUT`: the card stays with "Upload failed", "Retry" and "Remove" (until reload); Retry with the route passing ends in the real card. Hidden in Trash, Archive, Favorites, folders and searches.
- **The server makes the card.** The network log shows `POST /v1/uploads` with `card` (no `width` or `height`), then the `PUT`, whose answer has `data.cardId`; no `POST /v1/cards`. Close the tab once the `PUT` is sent in full: the card is there on the next open. A file of 8 MB or more goes in parts and its `complete` answers the `cardId`.
- **Checked just after.** The `PUT` answers before the file is checked and stored, so a picture's local preview stays up until the card has its own, then lies under it until that one loads (delay the stored picture with a route): no empty tile and no change of height between them. Upload `broken.svg` holding `<svg nope`: "File uploaded", then the card reads "This file couldn’t be read. Upload it again." in the grid and when opened, with no Download; "Refresh details" is refused.
- **Paste an image.** A `paste` `ClipboardEvent` with a `File`: "Uploading…", "File uploaded", an "Image:" card, composer empty; outside any field too.
- **Record audio.** Chromium with `--use-fake-ui-for-media-stream --use-fake-device-for-media-stream`: "Stop and Save" → "Audio recording saved", an "Audio:" card. "Discard" or Escape: nothing saved. A click outside keeps it open.

**Gotchas:**

- "Save" and "Focus" appear only with content; scope "Save" to the composer. Typing before it's ready is kept.
- A leading `# `, `- `, `> ` or `/` always saves as text.
- Text with a URL becomes a link card that keeps its text; trailing punctuation isn't part of the link, brackets the URL opens (`…/wiki/Teak_(wood)`) are.
- A draft splits into links only when every non-empty line is one http(s) URL (plain, self-titled, or `<…>`), at least two.
- Paste jobs save 10 links, then ~30 a minute (100 take 3–4 minutes), one per account on the server; closing the tab drops only the toast.
- Processing shows only an aria-hidden bar; watch the card's name. The summary is in the dialog's "Summary". An emptied note shows "Empty note".
- Free plan: 200 cards ("Free card limit reached", "Upgrade" → `/settings/plan`); bursts: "Too many cards created. Please wait a moment." Delete what each run creates.
- Files share one queue (`card_create_submitted` {via: `file_upload`} per file); three go up at a time; after a limit hit the rest aren't sent.
- Test video with WebM (VP9).
- Image tiles and the image dialog load resized copies from `files.<host>/__images/…`, which answer 200 to `If-None-Match`; only `…/stored/file/…` links answer Range and 304.
- Drops on the composer are refused ("Paste text or Markdown into this note."), as are files pasted into a card's note ("Paste plain text or Markdown.").
- A silent upload retries after a minute, twice, then "The upload stopped responding. Check your connection and try again." (hold the first `PUT` with `page.route`: "File uploaded" after ~62 s).

## Palette colors

User docs: [Features → Card types](../../../../apps/docs/content/docs/features.mdx#card-types).

- `palette-add`, `palette-remove`, `palette-limits`, `palette-search`, `palette-api`

**Reach it:**

- Open a palette card; "Add color" sits under the swatches. Apple and Android: [Apple app](./apps.md#apple-app-iphone-ipad-mac), [Android app](./apps.md#android-app).

**Proved by** `bunx e2e run src/web/palette-colors.e2e.ts` from `packages/tests` (Add, Remove and Undo, Limits).

*Driving it with the e2e MCP server and the CLI.*

- **Make a palette.** Save `#E63946 #F1FAEE #457B9D verify-<run-id>`; about 30 s later it's "Palette: …". Never edit a seeded palette. Open Add color, type a draft and press Escape. The palette stays open and reopening Add color clears the draft. Right-click a swatch and remove it. Check that only that color disappears, then Undo.
- **Search.** Remove it again; `#2A9D8F` + Enter shows chip "Remove #2A9D8F" and the palette; `/?color=457b9d` finds nothing.
- **CLI and API.** With `TEAK_API_URL` (`urls.apiOrigin`) and `TEAK_API_KEY` ([api-cli-mcp](./backend.md#api-cli-and-mcp); on the E2E stack `createApiAccount` from `packages/tests/src/helpers/app.ts`): `bun apps/cli/src/index.ts cards update <id> --add-color 264653 --add-color "#eaac8b" …` until `cards get <id>` lists 12. One more exits 1 "A palette holds up to 12 colors"; `PATCH` `{"removeColors":["#EAAC8B"],"addColors":["#000000"]}` swaps (200). `--add-color teal` exits 2; a text card answers 400 `TYPE_MISMATCH`; removing the last color 400 `INVALID_INPUT` "A palette needs at least one color".
- **MCP.** `teak_v1_update_card` lists `addColors`/`removeColors`; a `removeColors` call answers "Card updated" with the new `colors`.
- **Cleanup.** Delete the palette forever; revoke the key.

**Gotchas:**

- Plain text `#2A9D8F` (from `?q=`) searches the card's text, not its colors.
- The toast waits for the server; slow drivers can miss its 10 s.
- Escape outside the popover closes the card.

## Tables in notes

User docs: [Features → Tables in notes](../../../../apps/docs/content/docs/features.mdx#tables-in-notes).

- `table-insert`, `table-keys`, `table-menu`, `table-paste`, `table-roundtrip`, `table-tiles`, `table-native`

**Reach it:**

- A text card, the composer, or Focus (⌘E) → `/table`.
- Apple and Android: open a note under `#scenario-note-tables` or `#scenario-checklists`.

**Proved by** `bunx e2e run src/web/note-tables.e2e.ts` from `packages/tests` (Insert and fill, Menu, Save and reopen).

*Driving it with Playwright (or e2e MCP).*

Preconditions: no seed makes the `note-tables` pack ("Before driving" in [the skill](../SKILL.md#before-driving)): make cards by hand or report the step unreachable. Mint a key (`scripts/api-key.ts mint`) to read `GET $SITE/v1/cards/<id>`.

Steps:

- **Round-trip.** Each pack note's `content` and `updatedAt` are unchanged after opening `/?card=<id>`. "An aligned table", "A ragged table" and "A table in a quote" show literal text with no `table` role. The 20 × 200 table scrolls inside its wrapper (`document.documentElement.scrollWidth` equals the viewport).
- **Paste.** Three lines into a cell join into one; a pasted GFM table becomes a second table; ⌘Z removes it.
- **Table menu.** In a card, focus a table cell. Alt+F10 focuses Table options. Enter opens the menu. Escape closes only the menu and returns focus to the editor.
- **Focus.** ⌘E in a cell opens Focus with the table; Esc twice with no change saves nothing.
- **Native apps.** As in [apple](./apps.md#apple-app-iphone-ipad-mac) or [android](./apps.md#android-app), with `note-tables` and `checklists` seeded. In "Packing list" tap "Pack item 001": it ticks and drops below open items; `GET $SITE/v1/cards/<id>` shows `- [x] Pack item 001` last with other lines unchanged; the web ticks live. Offline, a tapped box flips back with "Couldn't update the checklist. Try again." Untick afterwards.
- **Clean up.** `DELETE $SITE/v1/cards/<id>` then `?permanent=true`; the pack's by tag (`GET $SITE/v1/cards?tag=scenario-note-tables`), never by keyword.

**Gotchas:**

- The ⋯ menu acts on the cursor's cell: Tab into a new column before deleting it.
- The `[[` menu doesn't open in a cell.
- One aligned, ragged or nested table keeps the whole web note literal ("Checklist with a table"); native apps keep only that table literal.

## Card links

User docs: [Features → Link cards](../../../../apps/docs/content/docs/features.mdx#link-cards).

- `link-insert`, `link-pills`, `linked-from`, `link-tiles`, `links-api`

**Reach it:**

- A note, the composer, or Focus (native: Edit) → `[[` → "Link a card" ([apple](./apps.md#apple-app-iphone-ipad-mac) `apple-card-link-picker`, [android](./apps.md#android-app) `android-card-link-picker`).
- Any open card → "Linked from".
- `teak links <card-id>`, `GET /v1/cards/<card-id>`, `teak_v1_get_card_links`.

**Proved by** `bunx e2e run src/web/card-links.e2e.ts` from `packages/tests` (Insert, Live title, Open).

Preconditions: no seed makes the `card-links` and `backlinks` packs ("Before driving" in [the skill](../SKILL.md#before-driving)); locally make the cards by hand or report the step unreachable. Pills and "Linked from" update within a second of a save.

Steps:

- **Ranking and room for Save.** With "verify-<run-id>-1" and "verify-<run-id>-12.txt", `[[verify-<run-id>-1` lists the first first. "Save" stays uncovered while the list is open (also at 390 px): the list stops above it or opens above the caret. In the library, the `/` and `[[` lists open over the cards beside the composer.
- **Missing.** `#scenario-card-links` → "Broken links": pills for the trashed card, "Gone" and "Someone else's" read "Missing card". Restoring "Trashed target" brings its title back; trash it again.
- **Linked from.** `#scenario-backlinks` → "Hub with 60 backlinks": 50 notes and "and more", the archived source included, the trashed one not; a row opens.
- **Tiles.** "Links to itself" reads "Links to itself: Me", no `teak:`. `garden plan` finds the linking note.
- **Copy text.** `c` on a note with a pill: "Copied text"; `navigator.clipboard.readText()` (context granted `clipboard-read`) has the title, no `[[` or `teak:`.
- **API, CLI, MCP.** With a minted key: `curl -H "Authorization: Bearer $TEAK_API_KEY" "$BASE/v1/cards/<hub-id>"`: 59 `backlinks`, `backlinksTruncated: false` for the 60-link hub; 100 and `true` for the 120-link card; `GET /v1/cards/changes?since=0` items have no `links`. `TEAK_API_URL=$BASE TEAK_API_KEY=$TEAK_API_KEY bun apps/cli/src/index.ts links <hub-id>` prints "Linked from" lines (`--json`: the four fields). MCP `teak_v1_get_card_links` matches.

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

**Proved by** `bunx e2e run src/web/search-qualifiers.e2e.ts src/web/search-url.e2e.ts src/web/revisit.e2e.ts src/web/sidebar-navigation.e2e.ts src/web/folders.e2e.ts src/web/tags.e2e.ts src/web/offline.e2e.ts` from `packages/tests` (Search, Chips, Search in the URL, Revisit, Sidebar, Folder, Smart folder, Local library offline).

Precondition: a card holding this run's marker ([capture](./web.md#capture) or the API).

- **Word match.** `/?q=tag%3Arecipes%20soup` (wait 10 s): "Text: Recipe idea: roasted tomato soup…" and "Link: Tomato soup - Wikipedia"; `injectFaults(page, { observe })` (`.agents/skills/verify-teak/scripts/api-faults.cjs`) shows neither `matchedByMeaning: true`. Same for `is:fav soup` and `tag:design bauhaus`.
- **Some of the words.** API cards "<run-id> espresso tamping guide: pull a double shot of espresso with an even tamp" and "<run-id> cappuccino guide: steam the milk and pour a latte art heart over a double shot"; a minute later (an earlier search caches an empty ranking 10 minutes), `/?q=<run-id>%20cappuccino`: espresso `matchedByMeaning: true`, cappuccino not.
- **Overflow filters.** On desktop, open `/?q=first%20second%20third%20fourth%20fifth`. Open "2 more filters" and choose "Remove fourth". Reopen "1 more filter" and check that only "Remove fifth" remains.
- **Typed addresses.** `/?type=link,image`, `/?color=red,blue`, `/?q=tag:design` and `/?q=a,b` open (no redirect loop), the address respells to `%2C` and `%3A`, and the console has no hydration error.
- **No match.** "tag:zzzz-no-match-<run-id>": "Nothing found matching your filters", "Clear filters". Words only (`zzzz<run-id>`, typed, after Enter, or `/?q=`): "Nothing found for “…”" with "Clear search"; add `type:quote` and it's "Clear filters".
- **Did you mean.** Tag a card `kestrel-<run-id>`; `is:fav kestral-<run-id>` + Enter with that card a favorite: "Did you mean …kestrel-<run-id>…?" and a "Remove …" per chip; choosing it finds the card. Not offered when the corrected search finds nothing either, as with the card not a favorite. With related cards showing, it sits above "Hide related".
- **Local library.** Signed in, DevTools Application → IndexedDB shows `teak-library-<user id>`; switching to Favorites, Archive, a tag or a folder sends no `/cards/library` request and the order matches the server's; an API favorite shows in Favorites within a second (live socket); a word search shows tiles before the server answers. Offline (DevTools Network → Offline, or `context.setOffline(true)` in a Playwright script), "Start here" and "Moodboard" open with their names and cards, a card opens, and an empty Archive says so. Back online, sign out: the database is gone.
- **Save as a note.** `pr8vrf<run-id> qzxwvplm` + Enter → "Save as a note": "Saved", then the note is the one result. Not offered with `?type=image`. Delete the note after.
- **Search everything.** "soup" on `/archive` + Enter → "Search everything": `/?q=soup` with chip "Remove soup" and the recipe card; Back returns to `/archive?q=soup`.
- **Closest by meaning.** `/?q=lilies` (wait 10 s): only "Coral lily.webp", with "Hide related"; no "Nothing found" while waiting.
- **Nonsense.** `/?q=zxqvbnm` (wait 10 s): "Nothing found" in the starter library. A card whose text Teak reads from its page or file (a Wikipedia link, a PDF) and holds none of the words shows only as related (it goes with "Hide related").
- **More like this.** A card's "More like this": `?q=like:<id>`, chip "Similar to · <title>", closest cards first (a Teak starter card opens with the other Teak cards), the card itself never listed, not the whole library.
- **Results.** Marker + Enter: no count line above the grid; with related cards, "Hide related" → "Show related".
- **Tag chip in a card.** Tap tag `verify tag 🎉 with spaces` in a card dialog: dialog closes, chip "Remove tag verify tag 🎉 with spaces", URL `q=tag:"…"` without `card=`.
- **Types.** "type:quote": `/?type=quote`, "Remove type Quote"; checking "Palette" gives `type=quote%2Cpalette`; reload keeps both. "type:notes" → "Remove type Text"; "type:banana" → dashed "No type named banana".
- **Suggestions.** "ty" opens "Search suggestions"; Escape closes only it, and typing or ArrowDown opens it again. Enter takes the highlighted suggestion, or searches when none is.
- **Early typing.** The box shows with the page, before its code (`SearchField-*.js`) loads; words typed meanwhile still search.
- **Command palette.** Press Ctrl+K or ⌘K and check focus in “Search commands, folders and cards”. Search for a folder and press Enter. Repeat with a unique card title. Escape returns to the library.
- **Card actions.** Focus a tile, press Shift+F10, then Escape. Focus returns to the tile. Open More actions twice to toggle the same menu. Right-click the tile and choose Select. Cancel selection. On touch, scroll across a tile and check the menu stays closed, then hold to open it.
- **Selection.** Focus a card and press X. Open More actions and press Escape. Selection remains active. Cancel selection to leave without changing a card.
- **View menu.** Types "Text" … "Quote", "Show all types", "Newest first", "Oldest first", "Shuffle", "Revisit", "Title A–Z", "Site", "Recently updated", "Recently opened", "Save as smart folder…". "Title A–Z" adds `&sort=title`; open a card, close it, "Recently opened" lists it first. On a settled Everything page, recording the open should not reload the grid or detail.
- **Revisit.** View → "Revisit" shows one card at a time over the whole window. Click "Archive", then press → without clicking anything else: the next card is kept, so the keys survive a click. Drag a card more than 96 px and the text under it says "Release to keep" or "Release to archive". Space opens the card on top of the deck; Esc closes the card, and a second Esc leaves the deck. Opening it sends one `POST /v1/cards/revisit` and no `GET /v1/cards/library` page loop. Keep one, archive one and reload: "1 of 18", neither card in it; Undo before the reload brings its card back. A second browser on the same account shows the same cards in the same order.
- **Highlight search.** Highlight a passage in a link's Read tab and note it; search a word only the quote holds: the link's tile shows "Matched highlight" and the passage; a word only the note holds shows "Matched note". "Image": `?type=image`, button "View: Image". On `/?q=design`, "Newest first" adds `&sort=newest`, kept on reload.
- **Saved order.** Needs the `ordering-saved` pack, which no seed makes ("Before driving" in [the skill](../SKILL.md#before-driving)): make the cards by hand or report it unreachable. With it, `/?tag=scenario-ordering-saved` starts "Resaved: first saved 400 days ago, saved again yesterday"; "Oldest first" reverses; "yesterday" finds only it; folders, Favorites, Archive and Trash keep the order.
- **Navigation.** Hover or focus Favorites, Tags, a manual folder, Moodboard and Settings in turn. Let the first requests finish, then open each link. Within five seconds the page should reuse those answers, including Moodboard’s filtered grid. Check Back and `g f` still show the right view.
- **Views.** Favorites: tab "Favorites · Teak". Archive: "Nothing archived. Archive a card to keep it out of your library.". Trash: "Text: Old draft I meant to throw away.".
- **First load.** Reload Everything with a populated vault, then open a visible card. The first grid can render from the server response while the sidebar fetches folders. With a normal browser UA the response streams: the sidebar and a library skeleton arrive first and the grid follows in the same response when its cards are read (a bot UA, including the e2e browser's, gets the whole page at once). The response has a `Server-Timing` header with auth, session, data, loaders, render and app. Confirm the folders appear and open one from the sidebar. Reload a manual folder directly and check its title and cards, then open a smart folder and check its rule still filters the grid.
- **Live edits.** With Everything open in two tabs, favorite a visible text card in one. The other updates just that tile and keeps its scroll position. Undo the favorite and check both tabs.
- **Grid preview.** Save a long note with a marker near its end. The first grid response contains an excerpt. Open the note and confirm the marker is still present, then search for that marker and confirm the note appears.
- **Grid hydration.** On a signed-in reload, check that each card ID appears once. Focus a tile, resize across the column breakpoints, and open it with Enter. Escape should return focus to that same tile.
- **Load on demand.** On a fresh Everything visit, confirm Settings and the folder dialogs do not load their scripts until there is intent to open them. Open an image card, a text card, and the folder editor to check each still opens on its first use. The open card's code and the empty view's load on their own once the page is idle, so on a phone the first tap fetches no script.
- **Warm visit.** Open Everything and a manual folder once, then reload with a slow library read. The same account can see its recent grid while the read runs. Sign out and check that the browser's library snapshot is gone.
- **Vault ready.** Reload Everything as an established account. The grid opens without calling `/v1/vault-setup` when `/v1/me` says setup is complete. A new vault can still poll setup until its onboarding cards arrive.
- **Tags.** `g l`: "Find a tag", "Sort: Most used", "<tag> N cards". Choose Name, then open a row menu with Enter. Escape returns focus to that row’s More button. Typing sets `/tags?q=`; no match: "No tags match “<text>”." with "Clear search". At 320 px a 64-character tag ellipsizes (`scrollWidth` ≤ window). Tag `Verify-<run-id> Casing` shows that casing; `GET $SITE/v1/tags` the lowercase key. A tag opens `/?tag=<tag>`; one `back` returns.
- **Typed `#`.** In a card dialog's "Add tag…", type `#Verify-<run-id>` + Enter: the chip reads `verify-<run-id>`, the Tags page lists it without a second `#`, and `/?q=%23verify-<run-id>` finds the card. A tag the card already had with a `#` (saved through `PATCH /v1/cards/<id>` before this rule) stays on later edits.
- **Merge and rename.** "More for <tag>" → "Merge into…": ArrowDown, Enter, Enter merges. "Rename…" to `Verify-<RUN>-T1`: "Renamed “…” to “verify-<run>-t1”".
- **Transcript.** "crowded": only "Audio: Brand refresh voice memo.m4a".
- **Palette.** Control+k: the marker lists under "Cards"; Enter opens it with `?card=<id>`. "kestral-zzzz" offers "Search all for “kestral-zzzz”". Deutsch names the list "Vorschläge".

**Gotchas:**

- Enter acts on color, style, time and command words; keep them out of markers.
- Nonsense words can still match a bare URL or one-line note by meaning; use `tag:zzzz-no-match-<run-id>` for an empty search. Empty word searches wait up to 6 s for meaning matches.
- API-made cards reach search after a delay; processing can rename them, so match by marker.
- Home stays mounted behind folders, so text can appear twice in the DOM; trust `observe`.
- "secret"/"hidden" cards show only when the search names the tag.
- Phones show one chip plus "+N".

## Search operators

User docs: [Features → Smart search](../../../../apps/docs/content/docs/features.mdx#smart-search).

- `ops-exclude`, `ops-or`, `ops-groups`, `ops-suggest`, `ops-pills`, `ops-hidden`, `ops-smart-folders`, `ops-shortcuts`, `ops-api`

**Reach it:**

- Search box (`/`), the `?` sheet, the pack's smart folders.
- Apple and Android: `apple-search-operators` in [apple](./apps.md#apple-app-iphone-ipad-mac), `android-search-operators` in [android](./apps.md#android-app). Hints come from `packages/shared/search/suggestionHints.ts`.

**Proved by** `bunx e2e run src/web/search-operators.e2e.ts` from `packages/tests` (Exclude, Suggestions, OR and groups, Smart folders).

Preconditions: no seed makes the `search-operators` pack ("Before driving" in [the skill](../SKILL.md#before-driving)): make the cards a counted step reads by hand, or report it unreachable. The counts below assume that pack: 400 cards, folders "Inbox" and "Reading list", three smart folders.

Expected counts with that pack:

| Search, written as `#scenario-search-operators (…)` | Cards |
| --- | --- |
| `design` | 90 |
| `design -figma` | 60 |
| `#inspo -type:image` | 20 |
| `tag:fonts OR tag:type` | 55 |
| `(site:github.com OR site:gitlab.com) -is:archived` | 40 |
| `tag:hidden OR tag:fonts` | 45 (the 10 hidden diaries appear only here) |
| `-tag:hidden diary` | 0 |
| `"total due" -type:image` | 5 |
| `price:<100 OR price:>300` | 9 |

Steps:

- **Hidden.** `(tag:hidden OR tag:fonts)` shows "Hidden design diary"; `-tag:hidden diary` shows "Nothing found matching your filters".
- **Shortcuts.** `?`: "Search" lists ten rows.
- **API, CLI, MCP.** `GET $SITE/v1/cards?q=%23scenario-search-operators%20design%20-figma&limit=100` returns 60 across pages. `bun apps/cli/src/index.ts search '#scenario-search-operators (tag:fonts OR tag:type)' --all --json` returns 55. `bun apps/cli/src/index.ts search -tag:x` exits 2 with "To leave something out of a search, quote it". MCP `teak_v1_search_cards` with `q: "#scenario-search-operators -is:archived (site:github.com OR site:gitlab.com)"` returns 40.
- **Break it.** `--design`, `OR OR`, `(()`, `)design(`, `to-do`, `price:<-5`, `-like:x` and a 1,000-character `q` search without error.
- **Clean up.** List ids with `GET $SITE/v1/cards?tag=scenario-search-operators&limit=100`, again with `&archived=only`, and `q=%23scenario-search-operators%20tag%3Ahidden` for the hidden 10, following `pageInfo.nextCursor`; trash them with `POST $SITE/v1/cards/bulk` (`"operation":"delete"`, 100 a call). List `&trashed=true` and `DELETE $SITE/v1/cards/<id>?permanent=true` each. Delete the smart folders, and "Inbox" and "Reading list" if the seed's `folders` count shows it made them (ids from `GET $SITE/v1/folders`). Never clean up by keyword.

**Gotchas:**

- `-design` also drops "designer".
- In a shell, quote searches with `-` and pass a leading one after `--` (`teak search -- -tag:old`).
- Pills reorder: `-figma design` becomes `design -figma`.

## Pinned cards

User docs: [Features → Pinned cards](../../../../apps/docs/content/docs/features.mdx#pinned-cards).

- `pin-toggle`, `pin-strip`, `pin-mark`, `pin-reorder`, `pin-limit`, `pin-lifecycle`, `pin-search`, `pin-api`, `pin-export`

**Reach it:**

- Right-click or "More actions" on a card → "Pin to top", or `p`. Search `is:pinned`.

**Proved by** `bunx e2e run src/web/pinning.e2e.ts src/journey/03-api.e2e.ts src/journey/04-cli.e2e.ts src/journey/05-mcp.e2e.ts` from `packages/tests` (Pin from the menu, Reorder, Cap, Lifecycle, API, CLI, MCP).

Preconditions: notes `verify-<run-id> one`, `two`, `three`; for the cap, 13 more via `POST /v1/cards/bulk` (`operation: "create"`); a key from `scripts/api-key.ts mint`.

Steps:

- **Pin with P.** Focus "two", `p`; open "three", `p`, close: the row reads three, two, one.
- **Reorder.** Drag one pin across another with the mouse, or use the grip on a touch screen. Swiping the card outside the grip scrolls the strip. Escape during drag cancels. Alt+Arrow moves the focused pin and announces its new position. Reload to check the order.
- **Where the row shows.** A search, View → "Oldest first" or Favorites hides the row; searched notes show the corner pin.
- **Search.** `is:pinned verify-<run-id>` lists three; `verify-<run-id> -is:pinned` none; `is:` suggests "Pinned".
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

**Proved by** `bunx e2e run src/web/folder-rules.e2e.ts` from `packages/tests` (Tags and undo, Auto-file, Guards).

Preconditions: a local stack with the fake AI (no `bunx wrangler login`), which tags new text cards. **Auto-file** and **Guards** use the `folder-rules` pack, which no seed makes ("Before driving" in [the skill](../SKILL.md#before-driving)): make the folder by hand with the rules the step reads, or report it unreachable.

- **Edit.** "Edit folder" on "Start here": Name, Color, "Add a rule", no rule fields. "Add a rule" shows "Add these tags" (focused) and "Auto-file cards that match". Cancel.
- **Smart folders.** Edit… has only Name, Search and Color.

Cleanup: remove the marker chip from "Start here" and Save, undo any open run, delete the focaccia card for good.

**Gotchas:**

- Only changing tags or search runs rules; adding only a tag runs just the tags.
- The count checks your 500 newest cards ("N of your newest cards match" past that).
- Undo lasts 24 hours and only takes back what's still true.
- Real Workers AI picks its own tags, so auto-file results vary.

## Card tiles in the grid

User docs: [Features → Grid](../../../../apps/docs/content/docs/features.mdx#grid).

The web grid has one layout: a 16 px gap, columns at least 168 px wide and at most five. Notes, quotes, palettes and audio are uncaptioned 4:3 tiles with a gray border. Images and videos keep their shape (3:4 to 16:9), unframed. Links and documents are framed cards with a footer: an icon, the name, one short detail (a price, a file type) and the card's marks. No card shows a pin; the Pinned row hides the footer.

- `tile-note`, `tile-quote`, `tile-link`, `tile-document`, `tile-media`, `tile-palette`, `tile-audio`, `tile-marks`, `tile-states`, `tile-scroll-stable`, `tile-first-pictures`

**Reach it:**

- Everything, any folder, Favorites, a search, or "Revisit" in the View menu (same tile, unframed). Dark mode follows Settings → Appearance or the system. No density choice.

**Proved by** `bunx e2e run src/web/card-tiles.e2e.ts src/web/grid-layout-stability.e2e.ts` from `packages/tests` (Seeded types, Scroll without shifts).

*Driving it with the e2e MCP server and the API.*

- **Link covers.** `POST /v1/cards` `{"content":"https://example.com/","tags":["verify-<run-id>"]}` (key from `scripts/api-key.ts`); `#verify-<run-id>`: a globe and "example.com", footer "Example Domain" (or the address before details).
- **Processing.** Right after the `POST`: the processing bar, up to a minute.
- **Price.** A read price shows "$…" before the marks; the local stack rarely gets one, so `Card.test.ts` covers the cases.
- **Done and favorite.** `POST /v1/cards/<id>/done` and `PATCH /v1/cards/<id>/favorite` `{"isFavorited":true}`: the footer ends with check and heart. `F` on a note or image puts the heart bottom right (done is the open card's `D`).
- **Pinned.** `PATCH /v1/cards/<id>/pin` `{"isPinned":true}`: in "Pinned", no footer or pin mark.
- **States.** Hover, "Select", focus + ArrowRight, and video hover; screenshot with 18 px around the card (Select sits outside).
- **First pictures.** Precondition: Everything's newest ten cards have no picture (the local stack's seeded account starts that way; otherwise save ten `verify-<run-id>` notes first). Signed in, fetch `/app/` with the session's cookies: the first picture tiles after them have `loading="eager"` and `fetchpriority="high"` in the HTML, at most ten of them and only among the first 20 cards. At 1355×900 every picture on screen is eager, and its request starts before the app's scripts run (`performance.getEntriesByName(<LCP url>)[0].startTime` about 0.2 s, not 0.9 s).

**Gotchas:**

- Link images past the first pictures load lazily and cards arrive in batches; scroll and wait before a screenshot.
- Link previews need the stack's Containers (x86-64 Docker or `TEAK_DEV_CONTAINERS=1`); without them links show their address as title.

## Card actions

User docs: [Features → Grid](../../../../apps/docs/content/docs/features.mdx#grid), [Archive](../../../../apps/docs/content/docs/features.mdx#archive), [Trash](../../../../apps/docs/content/docs/features.mdx#trash).

- `card-open`, `card-code-preview`, `card-details-always`, `card-photo-details`, `card-saved-again`, `card-dialog-size`, `card-dialog-media-loading`, `card-audio-length`, `card-dialog-media-resume`, `grid-video-release`, `card-touch`, `card-keyboard-focus`, `card-archive`, `card-trash`, `card-restore`, `card-delete-forever`, `empty-trash`, `edit-link`, `menu-release`, `dialog-escape`, `card-favorite`, `card-bulk`, `trash-bulk`, `card-menu-keys`, `card-dialog-layout`, `card-side-panel`, `card-lightbox`, `card-notes`, `card-tags`, `card-folders`, `card-copy`, `link-image`

**Reach it:**

- `tap` a card ("Text: …", "Link: …", "Quote: …", "Palette: …", "Image: …"), Enter, or `/?card=<id>`; hover buttons or `right_click`; `/archive`, `/trash`.
- Card keys `f`, `e`, `t`, `x`, Delete; dialog keys `o` (⌘↵), `c`, `d`, `n`, `t`.

**Proved by** `bunx e2e run src/web/data-layer.e2e.ts src/web/done-states.e2e.ts src/web/file-code-preview.e2e.ts src/web/trash-delete-forever.e2e.ts src/journey/09-web-product-surfaces.e2e.ts src/journey/17-empty-trash.e2e.ts` from `packages/tests` (Source file preview, Favorite, Restore, Delete forever, Empty Trash, Bulk, Done caption).

Preconditions: signed in, a marked text card ([capture](./web.md#capture), [find](./web.md#find)). Undo anything done to seeded cards.

- **Side panel.** 1440×900, click a tile: dialog "Note" (no backdrop, `data-card-layout="panel"`, 520 px) at the right edge with the focus, the grid folds to fewer columns, the open tile is ringed (`aria-current="true"`) and in view. Click another tile: the panel shows that card and `?card=` changes. Click the search box and type: the panel stays. Escape: the panel closes and the tile has the focus. 1280 px: 460 px wide; 1920 px: 600 px; 1024 px: the panel lies over the library. Below 768 px: a sheet.
- **Card over Revisit.** `/?sort=revisit`, press the card: the same panel lies over the dimmed deck and has the focus, and the deck's keys do nothing. Escape closes the card, a second one the deck.
- **Lightbox.** `/?card=<id>` of an image, click the picture: a dialog named after it over the whole window, dark behind. Arrows and `f` do nothing; Escape, the picture, "Close" or the dark part closes only the lightbox, and the focus is on the picture's button. A video: click above its controls; the large one plays on from the same second while the card's is paused, and closing hands the time back. Once more at 390×844.
- **Open.** `tap` "Text: verify-<run-id> …": dialog "Note", `?card=<id>`. "Favorite", "Copy text", "Add to folder…", "More actions". No line over the tags; **Details** starts with "Type" (button "Note") and has "Added". No "Notes" field.
- **Card intent.** Hover a card briefly or focus it with the keyboard. The card details request begins before opening. Open within five seconds and confirm the dialog uses that answer. The live notification that records the open can refresh the detail afterward.
- **Sidebar for a link.** "Bauhaus": textbox "Title" right under the picture; **Details** has "Type" (button "Link"), "URL" with the site's icon, and "Author", "Publisher" and "Published" when the page says them; "Open", "Favorite", "Mark as read", "Copy link", "Add to folder…", "More actions". The panel's bar never scrolls.
- **Rapid next.** 25 quick clicks on "Next card"'s center (or ArrowRight): the button never moves; `?card=` lands 25 on (or last, disabled). `?` opens "Keyboard shortcuts"; Escape returns.
- **Right then left.** Five marked notes, `/?q=verify-<run-id>&sort=oldest`, open the middle, type, then dispatch ArrowRight and ArrowLeft `keydown` on `[role="dialog"]` in one `page.evaluate`: ends on the start card, text saved.
- **Details stay.** `i` does nothing; no "Hide details".
- **Photo details.** Pillow: `img = Image.new("RGB", (640, 480))`, `exif = img.getexif()`, `exif[0x010F] = "Teak Camera Co"`, `exif[0x0110] = "Verify One"`, `ifd = exif.get_ifd(0x8769)`, `ifd[0x9003] = "2026:05:17 14:30:05"`, `ifd[0x8827] = 400`, `ifd[0x9011] = "+05:30"`, `img.save(path, "JPEG", exif=exif.tobytes())`; upload as `verify-<run-id>-photo.jpg`. "More details": "Camera" "Teak Camera Co Verify One", "Taken" "May 17, 2026, 02:30 PM UTC+5:30", "ISO" "400"; no location. With `timezoneId: "America/Los_Angeles"` or `"Pacific/Auckland"` ("Cloud sessions in detail", `apps/docs/content/docs/(open-source)/development.mdx`) "Taken" stays, "Added" moves.
- **Saved again.** Make the `ordering-saved` pack's cards by hand (no seed makes it) ([find](./web.md#find)); "Resaved: first saved 400 days ago, saved again yesterday": "Added" 400 days ago, "Saved again" yesterday, no "Edited"; "Two days" only "Added". Deutsch: "Erneut gespeichert".
- **Notes.** Type in "Notes", Tab: "Saved" ~2 s ("Saving…", "Couldn't save") in one `role="status"` region present before any save; kept after reload.
- **Leave right after typing.** Leave within a second (type button, tag chip, Back): text kept. Reload at once: "Leave site?"; staying saves.
- **Tags.** `verify-<run-id>-tag` + Enter: "Remove tag verify-<run-id>-tag"; survives reload; `tag:verify-<run-id>-tag` finds it.
- **Quick tag edits.** `-t1`, `-t2`, `-t3` quickly: all saved. Backspace twice in the empty box: only `-t1` left. `VERIFY-<run-id>-T1`: "Already tagged #verify-<run-id>-t1".
- **Empty note.** Clear all, Escape: "Empty notes aren't saved. The note keeps its last text." (quotes: "Empty quotes aren't saved. The quote keeps its last text.").
- **Arrows after the card leaves the view.** On `/favorites?q=verify-<run-id>`, "Unfavorite" the middle of three: ArrowRight still opens the next.
- **Same action, every surface.** Favorite via right-click, grid `f`, dialog and bulk bar: instant, all agree after reload. Same for "Archive" ("Archived 1 card") and "Move to Trash" ("Moved 1 card to Trash"), each with "Undo".
- **Favorite and pin refreshes.** With the live library socket open, favorite a card and pin it. Each action updates the tile immediately, and the change remains after reload. The local write and its nearby live notification share a grid refresh.
- **Touch.** `viewport: 820×1180, hasTouch: true, isMobile: true`: "More actions" always shown, no "Favorite"/"Open link", heart beside it; menu "Select", "Add tags…", "Add to folder…", "Favorite", "Pin to top", "Refresh details", "Archive", "Move to Trash", no key letters; "More for Start here" and "More for <tag>" visible. Mouse at 1440 px: hidden until hover.
- **Keys in the menu.** Right-click lists "Favorite F", "Pin to top P", "Add Tags… T", "Archive E", "Select X", "Move to Trash Del" (⌫). Each key runs and closes: "f" favorites, "t" opens "Add tags", "x" "1 card selected". Dialog "More actions" "e": "Archived 1 card", dialog closes. Bulk "More actions" "f" favorites both. Header "New": "n" composer, "u" file picker.
- **Archive.** "Archived 1 card"; `/archive` lists it; "Unarchive": "Returned 1 card to the library".
- **Trash.** "Moved 1 card to Trash"; `/trash` lists it. From the dialog the card leaves the grid before the server answers; "Undo" restores.
- **Audio length.** `type:audio`: "Brand refresh voice memo.m4a" tile and player read 0:17 (seconds rounded down; 75 minutes reads 1:15:00).
- **Copy text.** Right-click "Gift ideas…" → "Copy text": "Copied to clipboard". With the first `navigator.clipboard.writeText` rejected: still "Copied to clipboard"; two failures: "Failed to copy to clipboard".
- **Copy image.** With `clipboard-read`/`clipboard-write`, a PNG → "Copy image" or `c`: "Image copied to clipboard", `image/png` on the clipboard.
- **Focus after deleting from the dialog.** Delete: focus on the next grid card (previous if last).
- **Add to folder and back.** "Add to folder…" → "Folders"; Escape returns focus to the dialog.
- **Card menu.** Focus More actions, press Enter, Arrow Down and Escape. The menu closes, focus returns to More actions and the card stays open.
- **Link title.** A link with no title override shows the preview title. On a temporary link, type a new Title and press Enter. Focus leaves the field, the card stays open and reopening it shows the saved title. Covered by `edit-link.e2e.ts`.
- **Edit link.** Right-click a marked link → "Edit link…": "Address", "Saving a new address refreshes the card’s preview." `not a link`: "Use an http or https link."; `https://example.org/verify-<run-id>`: "Link saved. Its preview will refresh in a moment." Also the pencil beside "URL". With highlights: "Remove this link's highlights before changing its URL". None on notes, quotes, files, Trash.
- **Keyboard focus.** Tab to a card: "Select", "Favorite", "More actions" shown; `aria-keyshortcuts` "Enter F P T E Delete X" ("Backspace" on a Mac) plus "Control+C" ("Meta+C") on text, link, image; selected: "Enter X"; Trash: "Enter Delete X"; Pinned: "Enter F P T E Delete".
- **Select all.** ⌘A (Ctrl+A off a Mac) selects every shown card, no text highlight. An `x`-selected card keeps the red ring when focused.
- **Trash in bulk.** "Cards in Trash are deleted forever after 30 days."; two selected → "Delete forever" → "Delete 2 cards forever?" → "2 cards permanently deleted".
- **Remove from this folder.** In `/f/<id>`: "Removed 1 card from <folder>" with "Undo"; not in Everything's menu.
- **Right-click release.** `mouse.down({ button: "right" })`, `mouse.up({ button: "right" })` in the lower half: menu stays, nothing runs.
- **Escape over a tooltip.** With "Favorite"'s tooltip shown, one Escape closes the dialog.
- **Folders section.** "Folders" above "Tags" with "In <folder>. Change folders".
- **PDF.** In the panel the browser's PDF viewer has no toolbar (it doesn't fit).
- **Media placeholder.** Delay the file 3 s (`page.route`, `route.continue()`): `img[data-loading]` pulses (PDF: `[data-slot="media-loading"]`) until loaded.
- **Video resume.** `page.route` the file to `abort()` once, seek past the buffer: resumes on `?teak_retry=1` at the same second.
- **Hover video release.** `/?type=video`, strip sprites: `injectFaults(page, { rewriteQuery: (name, value) => name === "GET /v1/cards/library" && value?.items ? { ...value, items: value.items.map((c) => c.type === "video" ? { ...c, updatedAt: c.updatedAt + 1, videoScrub: null } : c) } : undefined })`. Hover: one `video`; ~2 s after leaving `document.querySelectorAll("[data-card-id] video")` is empty.
- **Phone note.** 390 px: "Tags" right under a one-line note.

**Gotchas:**

- Scope "More actions" (every card, the dialog and the bulk bar have one).
- Hover buttons are untabbable until hovered; right-click instead.
- The panel takes letter keys at once, while the focus is in it; click into a field before typing. With the focus in the library, the library's keys work instead.
- "Empty Trash" empties the whole account's Trash, hidden and seeded included: never on a shared account without asking. Leave "Old draft I meant to throw away." in Trash.
- On `/?tag=<tag>`, the grid's tag dialog keeps the card's tags after the grid empties.
- "secret" or "hidden" hides the card ("Hidden. Search #secret to see it.").
- A tag over 64 characters: "Each tag must be at most 64 characters" (`aria-invalid="true"`, no toast); at 100: "A card can have at most 100 tags"; Tags → "Rename…": "Tags can be at most 64 characters".
- Real AI (`bunx wrangler login`) adds its own "Remove Teak tag …" chips.
- The e2e MCP browser runs in UTC; use `timezoneId` for "Taken". `fixture-exif.jpg` isn't decodable; upload a real JPEG.
- Tile previews strip Markdown: "Welcome to Teak…" reads "Save anything. Paste a link, …".
- Closing a grid-opened card goes Back (from `/settings`, open and close two: one Back lands there); a link-opened card or a search change replaces the URL.

## Opening links

User docs: [Features → Saved copies of pages](../../../../apps/docs/content/docs/features.mdx#saved-copies-of-pages).

On the web, every way to open a link card's page goes one path. A link with an archived copy opens a new tab at `/open/<cardId>`, which checks the page: alive or unsure goes on to the original; gone (404, 410, dead domain) shows Teak's archived copy. A link without a copy opens directly. A page found gone gets an "Archived copy" chip in the card dialog.

- `open-link-route`, `open-check`, `archive-view`, `archive-missing`, `open-unavailable`, `dead-chip`, `gone-mark`

**Reach it:**

- "Open link" on a card, the dialog's title or image, or `/open/<cardId>`.

**Proved by** `bunx e2e run src/web/dead-link.e2e.ts` from `packages/tests` (Alive or unsure, No copy).

Preconditions: seed `dead-links` ("Before driving" in [the skill](../SKILL.md#before-driving)); its links point at httpbin.org. On the E2E stack the fetcher only reaches a local server: start one that answers `/status/<code>` (e.g. `bun -e 'Bun.serve({port:4590,fetch:(r)=>new Response(null,{status:Number(new URL(r.url).pathname.split("/")[2])||200})})'`) and seed with `"origin":"http://1.1.1.1/teak-e2e-forward/4590"`. Search `#scenario-dead-links`.

- **Gone.** "Gone: 404" → "Open link": `/open/<id>` shows "Opening httpbin.org…", then the bar ("Saved Oct 19, 2026 from httpbin.org") and a frame with `sandbox` `allow-popups allow-popups-to-escape-sandbox` (no `allow-scripts`) reading "Scripts are blocked in this copy." Same for "Gone: 410", "Gone: the domain no longer exists" and "Gone, kept as text only" ("Text-only copy").
- **Cached.** Reopening within 6 hours skips "Opening…".
- **Over `/v1`.** The network log shows `POST /v1/cards/<id>/link-check` for the open, and the dialog chip reads `GET /v1/cards/<id>/link-check`; no `/app/card/linkCheck/...` call.
- **Try the original.** Loads the real 404 in the tab; Back returns. "Open in Teak" opens the card's dialog.
- **Gone mark.** Without opening it, "Gone: 410" has the crossed-globe mark on its tile and "Gone from the web" in its open panel; `is:gone` lists only it ("Gone" is suggested after `is:`), and `-is:gone` leaves it out. The background check that sets the mark is in [backend](./backend.md#backend) **Saved-link sweep**.
- **Dialog chip.** "Gone: 404" shows the chip after "httpbin.org"; the title's `href` is unchanged.
- **Unavailable.** `/open/not-a-card` and the "Gone, in Trash" card: the wordmark, "This card isn’t available.", "Back to Teak", tab "Card not available · Teak".
- **390 px, dark, keyboard.** "No longer available" with buttons under "More actions"; the frame stays white in dark; Tab reaches the bar before the frame.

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

**Proved by** `bunx e2e run src/web/link-states.e2e.ts` from `packages/tests` (States).

*Driving it with e2e MCP and the API.*

Preconditions: seed `page-archive-mix` ("Before driving" in [the skill](../SKILL.md#before-driving)) for **States**; the full and text-only cards store no copy, so only their Details row is real. The link-fetch Container (x86-64 Docker or `TEAK_DEV_CONTAINERS=1`) builds every copy, the extension's included: without it, a save keeps retrying and ends "Couldn't save a copy".

- **Mobile archive.** At 390 × 844, open More actions and check that Try the original and Open in Teak keep their desktop destinations. Escape returns focus to the trigger.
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

- Open an uploaded image and check that the picture loads and the placeholder disappears. Edit a test quote, close with Escape and reopen to verify the saved text.
- While a test card is open, mark it done and use Undo on the notification. Verify the card stays open and offers Mark as done again.
- Open a saved article's card; `R` or **Preview** switches. Search a phrase inside an article.

**Proved by** `bunx e2e run src/web/reader.e2e.ts` from `packages/tests` (Toggle).

*Driving it with e2e MCP and the API.*

Preconditions: seed `reader-mix` ("Before driving" in [the skill](../SKILL.md#before-driving)); no seed makes `reader-search-1000`. A live article needs the link-fetch Container, which builds the copy and parses the article; `POST /v1/page-snapshots/upload` ([Saved copies of pages](./web.md#saved-copies-of-pages)) avoids reaching the page itself.

Steps:

- **States.** In `#scenario-reader`: "The patient garden: a long read" opens on Read with images, a table that scrolls inside itself at 390 px, code and a quote; "Garden hose, 25 m" has no toggle; "An article still being prepared" shows "Preparing the article…"; "An article that couldn't be prepared" shows "Couldn't prepare this article." with **Try again**; "A page too long to keep whole" ends "Article shortened to fit."; the Arabic article reads right to left.
- **Links.** Article links open a new tab; **Open original ↗** on a card whose page is gone opens its copy via `/open/<cardId>`.
- **No page controls.** With the link fetcher, save `https://en.wikipedia.org/wiki/Bauhaus`: no "[edit]" in Read or `?kind=article`.
- **Live save.** A long article by snapshot shows "Preparing the article…", then the article without reload; `article.wordCount` appears.
- **Search.** `lantern137` and `"amber kestrel lantern" type:link` match article text only.
- **API.** `GET /v1/cards/<id>/content?kind=article` returns `kind: "article"` with `https://…/article-image/…` URLs; without `kind` an article card answers `404 NO_CONTENT`; `?kind=video` is `400 INVALID_INPUT`. `bun apps/cli/src/index.ts cards content <id> --kind article` prints it.
- **Wiki articles.** Older articles keep their Markdown until **Refresh details**. To test new extraction undeployed, run `parseArticle` (`src/pageArchive/articleParse.ts`) then `settleArticle` locally on the saved copy (`pageArchive.storageKey`) with an `encodeImage` that returns its input, then serve it with `injectFaults(page, { rewriteQuery })` (`.agents/skills/verify-teak/scripts/api-faults.cjs`) pointing `articleUrl` and `articleImageUrls` at the files host with a new `textKey` and `imageKeys`, and `page.route` answering with `access-control-allow-origin: *`. "Tomato soup" shows "Food energy (per 100 g serving): 30 kcal (130 kJ)".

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

**Proved by** `bunx e2e run src/web/highlights.e2e.ts src/journey/03-api.e2e.ts src/journey/04-cli.e2e.ts` from `packages/tests` (Make one, Note, API and CLI).

*Driving it with e2e MCP and the API.*

Preconditions: seed `reader-mix` ("Before driving" in [the skill](../SKILL.md#before-driving)) and wait for `article.wordCount` in `GET /v1/cards?q=%23scenario-reader&include=metadata`. No seed makes the `highlights-mix` pack: make highlights by hand or report the step unreachable. Import fixtures: `packages/tests/src/web/import-fixtures/instapaper-highlights.csv` (49 selections) and `omnivore-highlights.zip`.

Steps:

- **Whole words.** Select "ept" … "mois": the quote runs "kept" to "moisture".
- **Note across the save.** `H`, click before the write returns (throttle): a draft typed meanwhile is saved.
- **Over `/v1`.** The network log shows `POST /v1/cards/<id>/highlights` with `articleKey`, `start` and `end`, answered `201` with `source: "reader"` and `merged: false`; the note is `PATCH /v1/highlights/<id>`, Remove `DELETE`. No `/app/highlight/...` call.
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

**Proved by** `bunx e2e run src/web/link-states.e2e.ts` from `packages/tests` (Spoken phrase, YouTube facts).

Preconditions: seed `link-transcripts` ("Before driving" in [the skill](../SKILL.md#before-driving)) for the seeded steps; search `#scenario-link-transcripts`. Live saves need the link-fetch and media Containers (x86-64 Docker or `TEAK_DEV_CONTAINERS=1` locally); Whisper is fake without `bunx wrangler login`.

- **CJK.** "こんにちは" lists "A Vimeo video with Japanese captions".
- **No transcript.** "A Spotify episode (no public audio)" has no transcript summary and no other episode's phrase finds it.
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

- Settings → "Import & export" (`/settings/data`) → region "Import", or the palette's "Import".

**Proved by** `bunx e2e run src/web/import-csv.e2e.ts src/web/import-teak-archive.e2e.ts` from `packages/tests` (Import a CSV, Missing url column, Teak archive fixture).

Preconditions: no import running. Fixtures in `packages/tests/src/web/import-fixtures/` (upload paths relative to `packages/tests`): `full.csv`, `aliases.csv`, `no-url.csv`, `variants.csv`, `unsafe-urls.csv`, `semicolon.csv`, `unclosed-quote.csv`. Edge-case files, `links.txt` among them, are in `apps/core-worker/src/workflows/import/sources/fixtures/`.

Steps:

- **Picker.** "Import from" lists, in order: "Browser bookmarks", "CSV file", "Text file of links", "Pocket", "Raindrop.io", "Instapaper", "Readwise Reader", "Omnivore", "Linkwarden", "mymind", "Teak archive".
- **CSV hint.** "CSV file" → "Example": `url,title,tags,folder,note,created` and a row that scrolls in its block at 390 px.
- **Semicolons.** `semicolon.csv`: "2 created, 0 skipped", card "Semicolon; title" tagged "a", "b".
- **A broken row.** `unclosed-quote.csv`: "2 created, 0 skipped, 2 failed"; "Row 2" with "This row has a quote that is never closed. …" and "Space in link" with "Row 5: CSV link isn't a valid web address".
- **Duplicates and the report.** `variants.csv`: "1 created, 2 skipped"; again: "0 created, 3 skipped". `unsafe-urls.csv`: "1 created", "3 failed": "Script" with "Row 2: CSV link is unsafe…", "Data" with "Row 3: …", "No link" with "Row 4 has no url" (no "Row 4" label above).

  ```bash
  python3 -I - teak-export-<date>.zip broken.zip "files/<card id>-<marker>-c.png" <<'PY'
  import sys
  src, dst, name = sys.argv[1], sys.argv[2], sys.argv[3].encode()
  d = bytearray(open(src, "rb").read())
  i = d.find(name)
  while d[i - 30:i - 26] != b"PK\x03\x04":
      assert i >= 0, "no local header for that name"
      i = d.find(name, i + 1)
  d[i + len(name) - 1] = ord("x")  # .png -> .pnx in the local header only
  open(dst, "wb").write(d)
  PY
  ```

- **Teak archive with one bad file.** Make a fresh emulator user: `POST <emulatorOrigin>/user_management/users` with `Authorization: Bearer sk_test_default` and `{"email", "email_verified": true, "first_name", "last_name", "password"}`; sign in as it ([sign-in](./web.md#sign-in-and-sign-out)). "Teak archive" ("Up to 5.0 GB."), set `broken.zip` on `input[type=file][accept=".zip"]`, "Start import": "Last import: 36 created, 1 skipped, 1 failed — just now" (from a 38-card export; always exactly 1 failed). Only "<marker>-c.png" fails ("This file couldn't be imported from the archive. Upload it on its own.", also in `teak-import-report.txt`); "-a", "-b", "-d" import with images.
- **Text file of links.** `links.txt`: "3 created, 0 skipped, 1 failed", the third titled "Third | with a pipe"; "not a link line" with "Line 6 isn't a link". A file or CSV with `example.com/<marker>` saves `https://example.com/<marker>`.
- **Clean up.** Trash imported cards and folders ("Work / Design", "Reading", "Projects / Teak"), delete the fresh account, and delete the marked images forever.

**Gotchas:**

- A new import mode needs the Core Worker deployed: the backend checks the mode and the Workflow parses it.
- `bun test apps/core-worker/src/workflows/import` runs the parsers and the import Workflow.
- Rows count like a spreadsheet (header is row 1).
- Free plan stops at 200 cards and slows after 30: use an account with room.
- Deleting a file from an archive doesn't test `import-archive-partial` ("Missing ZIP entry" is caught before extraction); use the header change.
- The cause of an extraction failure is in the Core Worker log as `[workflows/import] file extraction failed` with its `failureClass`, locally in `.agents/.state/stack.log`.
- Export runs once a week per account: keep the first ZIP.

## Export

User docs: [Export](../../../../apps/docs/content/docs/%28data%29/export.mdx).

- `export-start`, `export-progress`, `export-ready`, `export-quota`

**Reach it:**

- Settings → "Import & export" (`/settings/data`) → "Export", or the palette's "Export".

**Proved by** `bunx e2e run src/web/export.e2e.ts src/journey/15-background-work.e2e.ts` from `packages/tests` (Ready).

Precondition: signed in ([sign-in](./web.md#sign-in-and-sign-out)) on a fresh local-stack account; an export uses the account's week.

Steps:

- **Double-click.** Two `tap`s on "Start export" within a second: "Export started. …", "Cancel export", "Preparing your export…" or "Snapshotting your cards"; no "Export canceled.".
- **Cancel still works.** After two seconds, "Cancel export": "Export canceled."

**Gotchas:**

- The week counts from the start, so "Next export available" can precede "available until".
- A canceled export still uses the week.
- The countdown refreshes every 30 seconds.

## Docs site

teakvault.com's docs, built from `apps/docs/content` with Blume. Every page has a Markdown mirror at its URL plus `.md`, and `llms.txt` and `llms-full.txt` list the site for agents.

- `docs-sidebar`, `docs-images`, `docs-related`, `docs-page`, `docs-agent-visibility`, `docs-header`, `docs-links`, `docs-blog`

**Reach it:**

- Locally: `bun run dev docs` (or `bun run --cwd apps/docs dev`), then `<docsOrigin>/docs` (the `docs` port from `bun run dev --status`).
- Production: `https://teakvault.com/docs`. Each push to `main`, Workers Builds builds `apps/web` (`bun run build` there builds this site first, and `apps/web/scripts/sitePlugin.ts` copies `apps/docs/dist` into its static assets) and deploys the `teak-frontend` Worker, which serves the site, answers `Accept: text/markdown` (`apps/web/src/server/site/`) and serves the app at `/app`; www redirects to the apex.
- Markdown: e.g. `/docs/testing.md`.
- Built site: `bun run --cwd apps/docs build:site`, then `bunx blume preview` in `apps/docs`.

**Proved by** `bunx e2e run src/docs/crawl.e2e.ts src/docs/pages.e2e.ts src/docs/meta.e2e.ts` from `packages/tests` (Links).

Precondition: the docs dev server answers `200` at `/docs`.

- **Sidebar.** `<docsOrigin>/docs/architecture`: "Welcome to Teak", "Features", "Support", then "Apps" (iPhone, iPad and Mac, Android, Browser Extensions, Raycast, CLI), "Data" (Import, Export), "Developers" (API, API Quickstart, TypeScript SDK, MCP, WebMCP, AI Agents), "Open Source" (Development, Architecture, Workspaces, Testing, Adding a Feature, Translating, Self-Hosting), "Legal", each with an icon; the current page highlighted, breadcrumb names the group, headings keep full titles ("Mac App", "Command Line").
- **Page.** Heading = `title`, description shown, "On this page" lists the H2s. Dark (`colorScheme: "dark"`) and 390px: `document.documentElement.scrollWidth` ≤ window width; wide tables scroll in their box.
- **Images.** `/docs/architecture`: an `img` in `article.prose` under the first paragraph whose alt starts "Teak's apps talk to the Core Worker"; `tap` enlarges it. `/docs/features`: the open card image has markers 1 to 3, and the list names Tags, Summary, Colors.
- **Agent text.** `/docs/testing` has no "Notes for agents"; `curl -s <docsOrigin>/docs/testing.md | grep "Notes for agents"` finds it.
- **Header.** `/docs/testing` and `/`: "Login", "Register", no visible "Open Teak". With cookie `teak_session_hint=1`, after reload only "Open Teak". Never all three.
- **Blog.** `<docsOrigin>/blog`: heading "Blog", **Subscribe with RSS** → `/blog/rss.xml`, cards (cover, "October 27, 2026", title, description) newest first. A post: cover, "<date> · Praveen Juge" above the title, no sidebar or previous/next, two **Related pages**. `curl -s <docsOrigin>/blog/rss.xml` (build or preview) lists posts. 390px: one column. Footers (not the header) link **Blog**.
- **Hosting.** After a deploy: `curl -sI https://teakvault.com/docs/api` 200 with `strict-transport-security`, `x-frame-options: DENY`, `access-control-allow-origin: *` once each; `/docs/api/` 307 to `/docs/api`; `https://www.teakvault.com/pricing` 308 to the apex; `/docs/skills` 301 to `/docs/ai-agents`; `/reference/operations/deletecard` 301 to `/reference/operations/delete-card` (`apps/docs/lib/referenceRedirects.ts`). `bun run build` writes `dist/_headers` (`apps/docs/scripts/security-headers.ts`) and `dist/_redirects`. `curl -s https://teakvault.com/robots.txt` matches `apps/docs/public/robots.txt` (`Disallow` for `/api/v1/`, `/mcp`, `/v1`, `/*public/fonts/`; the daily `e2e:docs` probe checks them).
- **Markdown negotiation.** Build the web app for production (`bun run build` in `apps/web`, which builds this site first), then `bunx vite preview` in `apps/web`. `curl -si -H 'Accept: text/markdown' <origin>/docs/testing`: 200, `content-type: text/markdown`, `vary: accept`, site headers; `/no-such-page` 404 with Markdown; `/pricing` 406, but 200 HTML for `Accept: text/markdown, text/html;q=0.9`. Without the header: HTML with `vary: accept`. `bun test src/server/site` in `apps/web` covers it.

**Gotchas:**

- In a shallow clone, `blume validate --strict` (and the pre-commit hook) fails with `BLUME_SHALLOW_GIT_HISTORY` for a new or moved page; run `git fetch --unshallow origin` once.
- The build refuses while the dev server runs: stop it, or `blume build --isolated`.
- The dev server doesn't serve `llms.txt` or `llms-full.txt`; use a build (`apps/docs/dist`) or preview.
- Group folders like `(open-source)` add no URL segment; renaming a file changes its URL, so add a redirect in `blume.config.ts`.
- `bun run dev` answers `Accept: text/markdown` itself, `blume preview` returns HTML, and neither runs the web Worker's negotiation: check 404 and 406 against a production web build (`vite preview` in `apps/web`).
- `/api` and `/mcp` on the docs dev server proxy to `TEAK_DEV_API_URL` (the Core Worker's `/api`; [api-cli-mcp](./backend.md#api-cli-and-mcp)).
