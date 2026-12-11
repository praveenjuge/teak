# Browser extension and Raycast

The Chrome and Firefox extension and the Raycast extension.

## Browser extension

User docs: [Browser extension](../../../../apps/docs/content/docs/%28apps%29/extension.mdx).

Each id's expected results are in the step named after it.

- `ext-sign-in`: popup sign-in through AuthKit; `teak-sdk` (`createTeakClient`, `createOAuthSession`) refreshes a minute before expiry and on a 401; only a refused refresh signs out.
- `ext-shortcut`: saves without the popup; opens the popup when signed out or at the limit; two quick presses make one card.
- `ext-resave`: one `POST /v1/cards`, no duplicate check; the card moves to the top and out of Archive.
- `ext-api-url`: the API at `VITE_PUBLIC_API_URL` (production `https://teakvault.com/api`).
- `ext-errors`, `ext-tooltips` (strings in `extension.toolbar`, `packages/i18n`; the manifest's `actionTitle` shows only until the first paint), `ext-font`.
- `ext-badge`: checked on tab activation, load and focus, cached five minutes per address; `#fragment`s dropped (`#/`, `#!` kept); never in incognito or browser pages; sign-out clears badges.
- `ext-context-menu`: **Save Page to Teak**, **Save Text to Teak**, **Save Asset to Teak**, then the popup (saves without it when `chrome.action.openPopup` is missing, as in Chrome before 127). A failed asset save words its reason in the popup's language: `FILE_TOO_LARGE`, `UNSUPPORTED_TYPE`, `UNSAFE_ASSET_URL`, and `ASSET_DOWNLOAD_FAILED` or `ASSET_IS_PAGE` for an image (`DETAIL_BY_CODE` in `apps/extension/lib/popupStatus.ts`).
- `ext-inline-poll`: inline Save buttons (X, Hacker News, Instagram, Pinterest…) ask for sign-in state every 15 s only while visible.

**Reach it:**

- Toolbar icon → popup → **Sign in**.
- Alt+Shift+S (⌥⇧S); rebind at `chrome://extensions/shortcuts` (**Save this page to Teak**) or Firefox's **Manage Extension Shortcuts** (`extension.manifest.saveCommand`).
- Hover the icon for its tooltip.

**Proved by** `bunx e2e run src/extension-live/popup.e2e.ts src/extension/oauth-runtime.e2e.ts` from `packages/tests` (`ext-resave`, `ext-badge`).

*Driving it with Playwright, Xvfb and xdotool.*

Preconditions: dev stack and doctor pass; `bun run setup --target extension`, then `(cd apps/extension && bunx wxt build --mode development)` → `.output/chrome-mv3-dev` (never a production build); `Xvfb :99 -screen 0 1440x900x24 &`, `xdotool`, `DISPLAY=:99`; a key from `scripts/api-key.ts mint`. Scripts live outside the repo and import `node_modules/playwright-core`.

- **Launch.** Fresh profile, `Default/Preferences` = `{"extensions":{"pinned_extensions":["negnmfifahnnagnbnfppmlgfajngdpob"]}}`; `chromium.launchPersistentContext(profile, { headless: false, viewport: null, args: ["--disable-extensions-except=<build>", "--load-extension=<build>", "--window-size=1440,900"] })`; service worker from `context.serviceWorkers()`.
- **Read the icon.** In the worker: `chrome.tabs.query({ active: true, lastFocusedWindow: true })`, `chrome.action.getBadgeText({ tabId })`, `chrome.action.getTitle({ tabId })`. Picture: top 90 px of `import -window root shot.png`; video: `ffmpeg -f x11grab -framerate 15 -video_size 1440x900 -i :99 out.mp4`.
- **`ext-sign-in`.** `popup.html` → "Sign in" → "Email", "Continue with email", "Password", "Sign in": the window closes; the popup shows the page; "Menu" (⋯) shows the email, "Open Teak", "Upload file", "Sign out". Set `teakOAuthCredentials`' `accessToken` to `"x".repeat(32)`: still signed in after a `401`, a refresh and a `200`; a dead `refreshToken` too: "Sign in".
- **`ext-shortcut`.** On `https://example.com/?verify-<run-id>=1`: `xdotool search --onlyvisible --class chromium | tail -1 | xargs -I{} xdotool windowfocus {}; xdotool key alt+shift+s`: within 300 ms "…" / "Saving to Teak…", then "✓" / "Saved to Teak"; `GET /v1/cards/duplicate?url=<page>` has a `cardId`. `chrome://version`: "!" "Cannot save content from chrome: pages…", cleared after 5 s. Two presses: one card. At the limit (make the `card-limit-199` pack's cards by hand, since no seed makes it, then save one): the popup "You've reached the free limit"; with `chrome.action.openPopup = () => Promise.reject(new Error("no gesture"))`: "!" with "You've reached the free limit" / "Upgrade to Pro for unlimited cards." (German: "Sie haben das kostenlose Limit erreicht").
- **`ext-api-url`.** Sign in on a build without `VITE_PUBLIC_API_URL`, rebuild with it set to another URL for the same deployment, keep the profile: still signed in, requests on the new URL, the credential's `siteUrl` updated after the next refresh. `apps/extension/__tests__/lib/oauthAuth.test.ts` covers the rest; the production edge path only after a release.
- **`ext-errors`.** Seed the sign-in (no WorkOS Connect locally): `createApiAccount` (`packages/tests/src/helpers/app.ts`), its `id` from `GET /v1/me`, then write `teakOAuthCredentials:<site URL>` = `{ accessToken: <key>, refreshToken: "unused", expiresAt: Date.now() + 36e5, siteUrl: <site URL>, issuer: <the emulator origin>, clientId: "client_local", userId: <id> }` and `teakOAuthOwner:<site URL>` = `<id>` (site URL `urls.apiOrigin`; emulator `urls.emulatorOrigin`). Route `/v1/me` to `locale: "de"` and `POST /v1/cards` to `route.abort("internetdisconnected")` or 429 `{ "code": "RATE_LIMITED" }`; open `popup.html` with `chrome.tabs.query` stubbed to an example.com tab: "Diese Seite konnte nicht gespeichert werden", "Teak ist nicht erreichbar. Prüfen Sie Ihre Verbindung und versuchen Sie es erneut." (or "Zu viele Speicherungen auf einmal. …"). English: "Couldn't reach Teak. Check your connection and try again." / "Too many saves at once. Wait a moment and try again." under "Couldn't save this page", "Couldn't save" or "Couldn't upload file". `PATCH /v1/cards/<id>` failures show the same line above "Erneut versuchen" (**Retry**), text kept; others: "Couldn't save tags." / "Couldn't save the note."
- **`ext-tooltips`.** Seeded sign-in, German, open `popup.html` once (`teakLocale: "de"`): "In Teak speichern"; `chrome://version` + shortcut: "Inhalte von Seiten wie chrome: können nicht gespeichert werden. …". `teakLocale` = `"en"`: repaints "Save to Teak" with no request. Seeded sign-ins can't save from the background ("Speichern fehlgeschlagen. …"); prove "✓" / "Bereits in Teak" with a real sign-in.
- **`ext-context-menu`.** Seeded sign-in, `https://example.com/**` routed to a small page. `xdotool` `windowfocus` (not `windowactivate`), `mousemove 700 500 click 3`, click **Save Page to Teak** (find it with `import -window root`): "Page saved", `contextMenuSave.status` `success`, a `cardId`. With `chrome.action.openPopup = undefined`: saved, no popup, no `unhandledrejection`. Asset errors: route an image to `403` (plain text or an HTML page) and right-click it → **Save Asset to Teak**: "Couldn't save" / "Teak couldn't download this file from the site. Save it to your computer, then upload it here."; an image answering `content-length` over 104857600: "This file is empty or over 100 MB." (German: "Diese Datei ist leer oder größer als 100 MB.").
- **`ext-font`.** `getComputedStyle(document.body).fontFamily` starts with `Allo`; `document.fonts` has `Allo` `100 900` loaded.
- **`ext-inline-poll`.** Launch the build's Chromium directly (`/opt/pw-browsers/chromium-*/chrome-linux64/chrome`, `--load-extension=<build>`, `--disable-features=DisableLoadExtensionCommandLineSwitch`, `--remote-debugging-port`) over raw CDP; count `TEAK_GET_AUTH_STATE` in the worker. `https://news.ycombinator.com/`: one per ~15 s. `Target.createTarget` + `Target.activateTarget` a blank tab: none in 46 s; back to HN: one at once.
- **Cleanup.** `DELETE /v1/cards/<id>` then `?permanent=true`, revoke the key, delete the profile, stop Xvfb.

**Gotchas:**

- Use a fresh profile each run: Chrome keeps an unpacked build's old worker, and `chrome.runtime.reload()` doesn't reload it.
- Only a real X key event (`xdotool`) fires an extension shortcut.
- The release bundle is minified; grep the source.
- `http://localhost` pages get 400 from the API, so the web app's tab has no badge.
- Firefox, Safari and incognito aren't reachable here; `apps/extension/__tests__/lib/savedPageCheck.test.ts` covers the incognito skip.

## Raycast

User docs: [Raycast](../../../../apps/docs/content/docs/%28apps%29/raycast.mdx).

- `ray-search`: qualifiers and Filters actions.
- `ray-card-actions`: archive and the other ⌘K actions.
- `ray-folders`: manual and smart folders as card lists.
- `ray-random`: 20 shuffled cards with Keep and Archive.
- `ray-similar`: similar cards.
- `ray-detail`: `[[` links, Linked from, link facts.
- `ray-tags`: rename, merge, delete tags.
- `ray-save`: Quick Save and Save to Teak with tags and a note.
- `ray-resave`: a re-save is one `POST /v1/cards` that moves the link to the top.
- `ray-trash-undo`: trashed stays gone until the toast's Undo.
- `ray-hidden`: help for hidden-card lists.
- `ray-ui`: layout, empty and failed lists, sign-in prompts.
- `ray-ai`: `search-cards`, `list-folders`, `update-card`.

**Reach it:**

- Raycast root search (Search Cards, Browse Tags, Quick Save…); ⌘K actions, ⌘P type menu; Raycast AI `@teak`.

**Proved by** `bunx e2e run src/journey/20-raycast-claude.e2e.ts` from `packages/tests` (Re-save).

*Driving it with Raycast and a Bun script.*

Preconditions:

- The E2E stack is running (never start or stop it); an emulator account with a key (`createSession` in `apps/apple/scripts/e2e-session.ts`, then `apiKeys.createUserApiKey`), seeded with `sample` ([README](./README.md), "Seeding a pack"). No seed makes `archive-mix`, `smart-folders`, `done-states` or `card-links`: make cards by hand or report the step unreachable.
- A copy of `apps/raycast` outside the monorepo with `npm ci`, so the published `teak-sdk` is used.

Steps:

- **Checks.** `bun run --cwd apps/raycast test`, `typecheck`, `lint`, `build`; in the copy `npx tsc --noEmit`, `npx ray build`, `bun test src/__tests__ --isolate`. `scripts/repo/generated-copies.test.ts` checks the generated done verbs and card link reader (`bun run generate`).
- **API calls.** A Bun script outside the repo mocks `@raycast/api` (`environment.isDevelopment: true`, `getPreferenceValues` returning the key, stub `showToast` and `open`), sets `TEAK_DEV_API_URL` to `apiOrigin`, imports the copy's `src/lib/api.ts`, and calls each API function (`setCardArchived`, `searchCards`, `setCardDone`, `listFolders`, `addCardToFolder`, `createSmartFolder`, `refreshCard`, `runTagOperation`, `quickSaveCard`).
- **Proof** in `.agents/.state/verify/<run-id>/raycast/api-proof.txt`: an archived card shows only under `archived: "only"`; a `shuffleSeed` repeats its order; a smart folder refuses cards (`SMART_FOLDER`); `completedAt` sets and clears and `is:done` lists it; tag operations end `completed`; tags and note read back; tagging `Secret` sets `isHidden`.
- **Trash after a late favorite.** `apps/raycast/src/__tests__/cardsListCommand.test.tsx` covers it; live, Favorite (⌘F) then Move to Trash (⌃X) at once: still gone seconds later; Undo (⌘Z) restores it in place.
- **In the Raycast app.** `bun run --cwd apps/raycast dev` (signed-in Raycast; `bun run dev raycast` points it at the local Core Worker's `/api` via `TEAK_DEV_API_URL`). Open `raycast://extensions/praveenjuge/teak-raycast/<command>` (**Always Run Command** once). Send keys with `osascript -e 'tell application "System Events" to keystroke "k" using command down'` only while Raycast is frontmost. Capture with `screencapture -x -o -l<id>`, or `-R` for panels. A person finishes browser sign-in. Capture each `ray-ui` state.
- **Cleanup.** Restore seeded cards, delete your smart folder and saves.

**Gotchas:**

- The dev command leaves the extension in Raycast's development list until removed.
- In the monorepo `teak-sdk` resolves to the workspace, so missing published calls fail only in the copy.
- Bursts get "Too many requests"; a second Refresh Details within a minute answers 429.
- The packs pass the free 200-card limit: save on a second account.
