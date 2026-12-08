# Account, settings and the app shell

Signing in and out, Settings, the language, the installed web app, and how the web app behaves when reads, saves or the connection fail. Features: [Sign in and sign out](#sign-in-and-sign-out), [Settings](#settings), [Language](#language), [Installed web app](#installed-web-app), [Errors and resilience](#errors-and-resilience).

## Sub-features

### Sign in and sign out

A signed-out visitor to any app route signs in with email and password on Teak's hosted WorkOS page and lands back in their library. A signed-in visitor goes from a sign-in or sign-up link straight into the app, and teakvault.com shows them "Open Teak". Signing out from Settings or the command palette returns to the hosted sign-in page.

- `auth-redirect`: anonymous app routes go to the hosted page (`loadAppSession`).
- `auth-sign-in`: email step, then password step.
- `auth-return` lands on `next`, or `/`.
- `auth-signed-in-entry`: signed in, `/sign-in` and `/sign-up` skip to `next`; `?reauth=1` and `?renew=1` don't.
- `app-loading-frame`: a wordless frame, never a spinner, sized by the `sidebar_state` and `sidebar_width` cookies.
- `auth-site-hint`: cookie `teak_session_hint=1` makes teakvault.com show "Open Teak".
- `auth-sign-out-settings` signs out from Settings.
- `auth-sign-out-palette` signs out from the command palette.
- `auth-first-sign-in`: the first sign-in creates the account from the session's claims.
- `auth-first-paint`: page loads are server-rendered and hydrate without losing input.

### Settings

Settings is pages under `/settings`: **Account** (`/settings`), **Plan** (`/settings/plan`), **Appearance** (`/settings/appearance`), **Integrations** (`/settings/integrations`), **Security** (`/settings/security`) and **Import & export** (`/settings/data`), each rows of name and control. API keys are created, shown once, and revoked on Integrations.

- `settings-open`: the Account page with "Signed in as" and "Sign out".
- `settings-account`: Plan and Cards used rows, Keyboard shortcuts, Help links, Version.
- `settings-overview`: below 768 px, "All settings" with a summary per page.
- `settings-nav`: "Settings pages", the breadcrumb, localized headings and titles.
- `app-shell-skip`: "Skip to content" is the first Tab stop.
- `focus-ring`: an instant navy ring (pale blue in dark) on focus.
- `settings-shortcut`: `G` `S` and the palette's "Settings: <page>".
- `settings-theme`: system, light and dark on Appearance.
- `settings-devices`: signed-in devices, 25 at a time, each sign-out-able.
- `settings-data-scope`: each page loads only its own data.
- `settings-apps`: store links for every app and extension.
- `settings-api-key-create`: a named key shown once, with Copy.
- `settings-api-key-revoke`: revoking stops a key and keeps other reveals.
- `settings-api-key-regenerate` replaces a key after a confirmation.
- `settings-plan`: current plan, upgrade or billing, and checkout's return.
- `settings-delete-account` asks for "delete account" in a field that starts empty.
- `settings-legacy-link`: `/settings?dialog=import|export` goes to `/settings/data#import|#export`.
- `not-found`: "Page not found" for unknown URLs, themed.

### Language

A user picks Teak's language in Settings on the web, Apple and Android apps: English, Español, Português (Brasil), Deutsch, Français, 日本語, 한국어 or 简体中文. It switches in place and saves to the account. Search syntax (`is:fav`, `type:image`, `OR`) stays English. The browser extension follows the account's language once signed in.

- `language-row`: eight languages in their own names.
- `language-switch`: in-place switch, `<html lang>`, Undo.
- `language-persist`: saved to the account, beating a stale `teak-locale` cookie.
- `language-formats`: localized dates, counts and plurals.
- `language-errors`: known server errors translated.
- `language-pseudo`: `en-XA` in development, exposing misses and overflow.
- `language-api`: read-only `locale` in `/v1/me`, the SDK and `teak whoami`.
- `language-sign-out`: sign-out clears the cookie.
- `apple-language`: the same on Apple, synced both ways, honoring the system per-app language.
- `android-language`: the same on Android, honoring Android 13+'s per-app language.

### Installed web app

Teak's web app installs from Chrome, Edge or Safari and opens on the library in its own window. In Chromium on Android or ChromeOS it is also a share target: text fills the composer (a link alone, or title, text and link on their own lines) and files go through the upload queue. Nothing is cached for offline use.

- `web-install-manifest`: static `/manifest.webmanifest` (from `apps/web/src/lib/installFiles.ts`): name "Teak", scope "/", standalone, four icons, `share_target` to `/share`, light and dark `theme-color`.
- `web-install-worker`: static `/sw.js` (`Service-Worker-Allowed: /`, `no-cache`) handling only POST `/share`: files into cache `teak-share`, 303 to `/?compose=1&…&share=<id>`; entries expire after an hour.
- `web-install-share-text`: `title`, `text`, `url` fill the composer and leave the URL.
- `web-install-share-files`: installed, files upload at once; in a tab only after "Save" on "Save the shared file to Teak?" (sessionStorage `teak:pending-share` asks again on reload); missing files say "Shared files couldn't be found. Share them again."
- `web-install-share-fallback`: `/share` without a worker keeps the text, adds `share=missing` for files, never sends to sign-in first.
- `web-install-signed-out`: a signed-out share survives sign-in.

### Errors and resilience

When a read or save fails or the connection drops, Teak says what happened where it happened and keeps what the person made: errors stay inside the app, an unsaved recording stays in its dialog, images retry with a fresh link, and failed deletes, sign-outs and going offline are reported.

Each id's expected results are in its step.

- `errors-page` (**Page**; Settings shows it under its header), `errors-sidebar-folders` (**Folders**; nothing in the collapsed rail), `errors-tags-summary` (**Tags summary**: two failed attempts, each a failed request or 45 s without a summary, 5 s apart, so ~95 s for a hung one; a later summary replaces the error), `errors-recording-save` (**Recording**), `errors-media-refresh` (**Link image**, **Dialog image**: one fresh-link retry, then link tiles show their screenshot), `errors-bulk-delete-forever`, `errors-sign-out`, `errors-offline`, `errors-theme-toggle` (steps of those names).
- `errors-delete-account`: a deletion that went through is never reported failed (a failed sign-out after it lands on sign-in); reopening "Delete account" clears the last error.

## How to get to it (user POV)

### Sign in and sign out

- Any app URL or `/sign-in` signed out; Settings → "Sign out" or Ctrl+K → "sign out"; teakvault.com's header (locally `bun run --cwd apps/docs build:site`, then `bunx blume preview` in `apps/docs`).

### Settings

- Sidebar "Settings", `G` `S`, or `/settings`; any "Upgrade" lands on `/settings/plan`; Security → "Delete your account".

### Language

- Settings → Appearance → "Language"; `?__locale=en-XA` in development.
- Apple: Settings → Language (Mac: General → Language), or the system's per-app language. Android: Settings → Appearance → Language, or system Settings → Apps → Teak Dev → Language.

### Installed web app

- Chrome or Edge: **Install Teak**; Safari: **File → Add to Dock**; iPhone: **Share → Add to Home Screen**. Android Chrome or ChromeOS: **Share** → **Teak**.

### Errors and resilience

- Any library page, `/tags`, Settings, the sidebar's Folders. "New" → "Record audio" (`R`). Link tiles and media dialogs. `/trash` → "Delete forever". Ctrl+K "Sign out", "Toggle theme". Offline. Settings → Account → "Delete account".

## Driving it with e2e MCP, the e2e runner, curl and the CLI

### Sign in and sign out

**Proved by** `bunx e2e run src/web/sign-in-entry.e2e.ts src/journey/07-account-lifecycle.e2e.ts src/web/data-layer.e2e.ts` from `packages/tests` (Redirect, Sign in, Deep link, Sign out (Settings), Signed-in entry, First paint).

Preconditions: `open_session` starts signed out; credentials are `account.email` and `account.password` in `.agents/.state/stack.json`.

- **Site hint.** `teak_session_hint=1` is set on sign-in and cleared on sign-out. On the built site with it: "Open Teak", no "Login" or "Register".
- **Search and empty views.** `/?q=<word>` and an empty `/archive` log neither "Switched to client rendering because the server rendering errored" nor "Hydration failed"; with `/assets/**.js` blocked, `/archive` shows "Nothing archived. Archive a card to keep it out of your library.".
- **Early input.** Six reloads of `/`: after `html[data-hydrated]`, fill "Search everything" at once; 3 s later it's kept.
- **Loading frame.** Serve the HTML burst with `data-slot="app-loading-shell"` with `/assets/**.js` blocked: sidebar, header, search, placeholders, no spinner (48 px rail with `sidebar_state=false`). Loading `/` normally, `[data-card-id]` never exceeds 30, and the first-paint grid is `aria-hidden="true"` and `inert`.
- **Slow session check.** After a warm load, hang API calls with ``context.route(`${apiOrigin}/v1/**`, () => {})`` and reload: the grid stays 12 s, no "We couldn't check your session."
- **Sign out (palette).** Control+k, "sign out", Enter: the emulator page.

**First sign-in** (local stacks):

- `POST <emulatorOrigin>/user_management/users` with `Authorization: Bearer sk_test_default` and `{"email":"dev+verify-<run-id>@example.org","email_verified":true,"first_name":"Verify","last_name":"Run","password":"…"}`.
- `sqlite3 "file:<D1 file>?immutable=1" "SELECT email, email_verified, name FROM users WHERE workos_user_id = '<id>'"` prints nothing ([backend](./backend.md#backend) has the D1 file).
- Sign in: `/` opens within seconds; the query now prints the address, `1`, "Verify Run". Delete the account from Settings → Security.

### Settings

**Proved by** `bunx e2e run src/web/settings-account.e2e.ts src/web/settings-navigation.e2e.ts src/web/settings-theme.e2e.ts src/web/composer-and-settings.e2e.ts src/web/command-palette.e2e.ts src/web/errors-pages.e2e.ts` from `packages/tests` (Navigate, Theme, Devices, Plan, Delete account (don't), Old links, Not found).

Preconditions: signed in ([sign-in](./account.md#sign-in-and-sign-out)); no key named for this run (at most 10 active keys).

- **Open.** Title "Settings · Teak", page "Account", "Signed in as" with name and email, "Sign out". At 390 px "All settings" replaces "Settings pages".
- **Account.** Free: "Upgrade to Pro" → `/settings/plan`; Pro: badge "Pro". "Cards used": "N of 200 cards", "M cards left" (Pro: "N cards saved, with no limit."). "Keyboard shortcuts" opens its dialog; Escape returns focus. "Docs", "Changelog", "Help", "Version".
- **Back keeps the library's place.** At 1280×500 on `/`, `window.scrollTo(0, 600)`, open Settings, `back`: `window.scrollY` is 600 once cards load (poll 5 s).
- **Data per page.** With `injectFaults(page, { observe })` (`.agents/skills/verify-teak/scripts/app-api-faults.cjs`): Plan and Appearance call none of `GET /v1/sessions`, `GET /v1/api-keys`, `GET /v1/exports/latest`; Integrations, Security and Import & export one each; Account all three; revisiting Security doesn't ask again.
- **Apps.** "Chrome", "Firefox", "iPhone & Mac", "Android", "Raycast" and "All apps" (teakvault.com/apps).
- **Create a key.** Empty: "No API keys yet. Create one to use the API, the CLI or an MCP client." Clicking "Name for a new key (optional)" focuses the field; `type` "verify-teak run", Enter: "API key created. Copy it now; it is only shown once.", "New API key" and "Copy", and "verify-teak run" over `teakapi_secret_live_<prefix>_••••••••`. Never copy the key out.
- **Regenerate.** "Regenerate …" → "Regenerate key": "API key regenerated. Copy the new key now."
- **Revoke.** With two new keys shown, revoke the older: "Revoke this API key?" (Escape keeps it), then "Revoke key": "API key revoked.", focus on the next "Revoke …" ("Create key" if none), the newer reveal stays. "Revoke all keys" → "Revoke all API keys?": Cancel; never confirm on the shared account.
- **Revoked key stops.** `bun .agents/skills/verify-teak/scripts/api-key.ts mint` (listed "verify-teak"), `check` → 200; revoke it in the list: `check` → 401 within 15 s; `revoke` clears the file. Revoke every key the run made.
- **Back from checkout.** `/settings/plan?checkout=success`: free shows "Finishing your upgrade. This takes a few seconds."; Pro shows "Welcome to Pro!" and drops the param. Real checkout needs Polar (not local).
- **Focus.** Tab on `/settings`: "Skip to content"; Enter, Tab: "Sign out", URL unchanged. The ring shows at once on "Upgrade to Pro" (light and dark).
- **Phone.** 390 px German: summaries wrap, never "…"; the email breaks only before `@`.

### Language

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
- **Apple.** As in [apple](./native-apps.md#apple-app-iphone-ipad-mac): Language → Deutsch turns every screen German with "Rückgängig"; `/v1/me` reads `"de"`. The web on 日本語: the app follows within seconds. iOS per-app Français: relaunches French, `/v1/me` reads `"fr"`.
- **Android.** As in [android](./native-apps.md#android-app): Language → Deutsch with a "Rückgängig" snackbar; `/v1/me` `"de"`; the app follows a web change. `adb shell am start -a android.settings.APP_LOCALE_SETTINGS -d package:com.praveenjuge.teak.debug` → Français: reopened, French, `/v1/me` `"fr"`.
- **Clean up.** Language → English; `/v1/me` says `"locale":"en"`.

### Installed web app

**Proved by** `bunx e2e run src/web/install.e2e.ts` from `packages/tests`.

*Driving it with the e2e runner and curl.*

- `bunx e2e run src/web/install.e2e.ts` from `packages/tests`: manifest and icons, a text-and-PNG share (composer filled, URL cleaned, reload asks again, "Save", image card saved) and a signed-out share. `--video on` records to `.e2e/chromium/results/`.
- `curl -sI <web>/sw.js` shows the worker's headers; `curl -s -i -X POST -F text=hi -F files=@<png> <web>/share` shows the fallback's 303 to `/?compose=1&text=hi&share=missing`.
- A real share sheet needs an Android emulator with Chrome and HTTPS.

### Errors and resilience

**Proved by** `bunx e2e run src/web/errors-reads.e2e.ts src/web/offline.e2e.ts` from `packages/tests` (Page, Tags summary, Offline).

*Driving it with Playwright.*

`scripts/app-api-faults.cjs` fails or rewrites named functions on one page's `POST <apiOrigin>/app/...`; `page.route` fails images. Sign in first and save `storageState`.

- **Folders.** `failQuery: (n) => n === "listFolders"`: "Couldn't load your folders." with "Try again".
- **Recording.** Chromium with `--use-fake-ui-for-media-stream --use-fake-device-for-media-stream`, mic allowed; `failRequest: (n) => n === "uploadAndCreateCard"`. `r`, 2 s, "Stop and Save": "Saving recording…" with "Download" (`recording_<time>.webm` or `.m4a`), then "Couldn't save the recording. Try again, or download it to keep it." with "Discard", "Download", "Try again"; nothing saved.
- **Link image.** "Tomato soup" preview (`link-preview-image%2F`) → 404, `failRequest: (n) => n.startsWith("POST /v1/cards/") && n.endsWith("/media-url")`; search `tomato`: screenshot shown, no page error.
- **Dialog image.** "Coral lily"'s first `/detail/` image → 403, `teak_retry` passes: `/?card=<id>` loads from `teak_retry`.
- **Bulk delete forever.** Two trashed marked notes; `failRequest: (n, args) => n === "DELETE /v1/cards/<first id>" && args.permanent === "true"`; `/trash?q=<marker>`, select both, "Delete forever": "1 card selected". Delete both via the API.
- **Sign out.** `page.route` `abort()`s POSTs with a `next-action` header; palette "Sign out": "Failed to sign out. Please try again.", still on `/`.
- **Theme toggle.** `colorScheme: "light"`, System: "Toggle theme" twice; `localStorage.theme` `dark`, then `system`.

## Gotchas

### Sign in and sign out

- Hosted WorkOS says "Continue with email" and "Sign in"; the emulator says "Continue". Never use its social sign-in links.
- "Verify your email" means the wrong account.
- On `127.0.0.1` set the hint cookie by hand.
- Make new accounts only on a local stack (`src/journey/01-signup.e2e.ts`).
- Assert the emulator's "Email" after sign-out, not a toast.
- Security's device sign-outs end sessions, other runs' included.
- "Please sign in again.", "We couldn't check your session", 503 "Sign-in is temporarily unavailable" or 400 "Invalid sign-in origin.": reopen the session, run the doctor, read `.agents/.state/stack.log`.

### Settings

- Key, device and app actions run only on their dialog's confirm; "Revoke all keys" kills other recipes' keys too.
- Wait for the status before reading "New API key".
- Screenshots after "Create key" show the full key: keep them out of PRs or revoke first.
- Unnamed keys are "Default API key", hidden in the list.
- "Sign out other devices" does 20 per press; "Sign out <device> (this device)" ends this session.
- Create and regenerate share five a minute ("Too many API keys created. Try again in a minute.").

### Language

- Production ignores the pseudo-locale; it's never saved, so the select shows English.
- Server-made text stays English: link facts, bylines, prices, import errors, connection names, and the API, MCP and CLI.
- Signed in, native apps use the account's language (English if never chosen); signed out, the device's.
- The Mac Debug app shares `com.praveenjuge.teak` with an installed Teak: afterwards `defaults delete com.praveenjuge.teak` `AppleLanguages`, `teak.language.applied` and `teak.language.pending`, and `PlistBuddy -c "Delete :teak.language"` on the `group.com.praveenjuge.teak` container's plist.
- To set the account's language directly: `PATCH <apiOrigin>/v1/me` with `{"locale":"de"}` and a session token (`scripts/api-key.ts session`, or Apple's `TEAK_UI_TEST_SESSION`).
- Apple system controls switch only after a relaunch.

### Installed web app

- The Claude desktop app's browser doesn't register service workers; use the e2e runner's Chromium.
- Wait for `navigator.serviceWorker.controller` before posting a share.
- A form posted to `/share` from another origin still hits the worker.

### Errors and resilience

- Inject faults before the first navigation; the browser rereads what the server render read on mount, so faults still show.
- Playwright's WebKit allows clipboard writes after an await; `hooks/__tests__/useCardClipboard.test.ts` covers image copy.
- If the route misses, the sign-out check really signs out; sign in again.
- Don't delete the stack's dev account; `lib/__tests__/accountDeletion.test.ts` and `hooks/__tests__/useSettingsController.delete.test.tsx` cover deletion.
