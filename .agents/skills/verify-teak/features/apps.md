# Apps and extensions

## Apple app (iPhone, iPad, Mac)

User docs: [Apple apps](../../../../apps/docs/content/docs/%28apps%29/apple.mdx).

- `apple-v1`, `apple-update-required`, `apple-pin`, `apple-archive`, `apple-bulk`, `apple-sort`, `apple-folders`, `apple-done`, `apple-search`, `apple-more-like-this`, `apple-refresh`, `apple-revisit`, `apple-card-links`, `apple-card-details`, `apple-tags`, `apple-card-link-picker`, `apple-empty-trash`, `apple-trash-undo`, `apple-link-edit`, `apple-suggested-tags`, `apple-smart-folder-search`, `apple-search-operators`, `apple-image-viewer`, `apple-audio-seek`, `apple-spotlight`, `apple-controls`, `apple-palette-colors`, `apple-iphone-duo`, `apple-markdown`, `apple-hidden`, `apple-safari-save`, `apple-intents`, `apple-quick-capture-widget`, `apple-favorites-widget`, `apple-share-folders`, `apple-share-details`, `apple-share-sheet`, `apple-note-tables`, `apple-tasks`, `apple-shared-rows`, `apple-commands`, `apple-save-file`

**Reach it:**

- iPhone: Home → **More** (Select, Revisit, Show, Sort, Save as smart folder…); **Folders** tab; Settings › Tags.
- iPad and Mac: sidebar (Home, Add and Settings on iPad only, Favorites, Archive, Tags, Trash, Folders, Types) and the toolbar's **More**.
- Mac: ⌘N opens Quick Capture; ⇧⌘R a floating Voice Memo recorder (close is off while audio would be lost); drops on the menu bar icon (**Settings › General › Show Teak in the menu bar**); Settings (⌘,) Account's **Upgrade…**/**Manage…** opens `<web>/settings/plan`.
- iPhone/iPad Settings: account card ("Free · 8 of 200 cards"), Appearance, Language, Tags, Version, Sign out, "Made with care by @praveenjuge", Delete account.
- A card: hold or right-click a tile; open for the done toggle and **More**. Copy: "Copied" / "Link copied".
- Any app's Share → Teak.

*Driving it with the iOS Simulator and xcodebuild.*

Preconditions:

- E2E stack up (`.agents/.state/stack.json`: `mode: "e2e"`, `ready: true`).
- `bun --no-env-file run apps/apple/scripts/e2e-session.ts` prints the launch environment (user id: `user.id` in base64 `TEAK_UI_TEST_SESSION`).
- `xcodebuild build -project apps/apple/Teak.xcodeproj -scheme Teak -destination "platform=iOS Simulator,name=<iPhone>" -derivedDataPath apps/apple/build/DerivedData`, `xcrun simctl install`, launch with `SIMCTL_CHILD_` variables. Mac: `-allowProvisioningUpdates`, `open -n --env K=V … Teak.app --args -teak.appearance light|dark`.
- Launch once, then seed the `sample` pack ("Before driving" in [the skill](../SKILL.md#before-driving)). No seed makes `archive-mix`, `smart-folders`, `done-states`, `hidden-mix`, `card-links`, `backlinks`, `card-details`, `save-details`, `revisit-sizes` or `search-qualifiers`: make cards by hand or report unreachable.
- Screenshots: `xcrun simctl io <device> screenshot`; Mac: only Teak's window (`screencapture -l <window id>`).

Steps:

- **Archive.** Hold a tile → **Archive**: "Archived 1 card" with **Undo**; More › Archive → **Unarchive**: "Returned 1 card to the library".
- **Bulk.** More › **Select** two, folder → "Design refs": "Added 2 cards to Design refs"; the heart and trash buttons work on both.
- **Sort.** More › **Shuffle**, then **Reshuffle**; every other order matches the web's for the same cards.
- **Opens with cards.** Sign in, wait for Home, quit, stop the network and open Teak: the newest cards show with a Retry line above them. Sign out: `FirstPage.plist` is gone from the app's Caches.
- **Window size (Mac).** Resize the library window, quit and reopen: it keeps that size.
- **Pin.** Hold a tile → **Pin to top**: a "Pinned" row above Home's grid. A search, filter, other sort or folder hides it. A 13th pin: "You can pin up to 12 cards. Unpin one first." Archived and trashed cards offer no pin.
- **Highlight match.** Search a word only a link's highlight holds: the tile shows "Matched highlight" and the passage.
- **Folders.** "Design refs" shows its cards. `type:link is:fav` → **Save as smart folder…**. Hold a folder → **Rename…** / **Delete** (Undo).
- **Done.** "A tv link" → **Mark as watched**: toggle "Watched"; `is:todo` leaves it out.
- **Search.** Return after each. `is:to` → "To do" chip. `#secret`: "Shows hidden cards". `things i may need`: no date chip; `march`: "Mar <year>". `1234` and `２０２４` stay words.
- **Search operators.** [search-operators](./web.md#search-operators)'s rows match the web. `design -` offers "Leave out …", `design o` offers "OR · Either side matches".
- **More like this.** **More** → **More like this**: "Similar to: <title>".
- **Refresh.** "Refreshing details. The summary and tags update shortly."; again: "This card is already refreshing. …"
- **Hidden hint.** Add tag `Secret` in Edit: "Hidden. Search #secret to see it."
- **Plan link (Mac).** At 200 cards, **Upgrade…** in Account, the status bar and a capture opens `<web>/settings/plan`.
- **Revisit.** Right keeps, left archives, **Undo** goes back. `#rv1` ends "All caught up"; **Undo last archive** returns to that card. The deck is the web's for the same view and day: a card kept here is gone from both.
- **Markdown.** ``A *italic*, ***both***, `code` and ~~gone~~ line`` plus a code block and table render in Allo and SF Mono; the tile reads plain text. "A long note with a table" isn't blank.
- **Card links.** `#scenario-backlinks hub` → "Source 60": pill "Hub with 60 backlinks" opens the hub's **Linked from**. "Broken links": three "Missing card", "Renamed after linking", RTL, CJK, emoji.
- **Card link picker.** Edit, " [[garden": "Link a card" lists "Garden plan", never the note; tap (Mac ↓ Return), **Save**: pill and backlink. Escape after `[[` keeps it closed.
- **Card details.** `#scenario-save-details`: "From example.org" with the page title; **Price**, **Published** and camera rows on matching cards.
- **Trash and Undo.** Hold → **Move to Trash**: no dialog, "Card moved to Trash" with **Undo** (`POST /v1/cards/{id}/restore`). Delete forever still asks.
- **Empty Trash.** Three cards → "Empty Trash" → "This permanently deletes 3 cards and their files. This can't be undone.": empty here and on the web.
- **Link title and address.** **Rename** matches on the web; blank restores. "Edit link…" `example.org`: "URL must use the http or https scheme"; `https://example.org/`: saved.
- **Suggested tags.** Dashed chips after the card's own tags: **Keep** adds one, **Remove** drops one, both on the web.
- **Smart folder search.** Hold "Design links" → "Edit search…": `trash` is refused with a reason. Restore `tag:design type:link`.
- **Tags.** Rename "design" → "design-systems" and back: the toast counts the cards. An empty or 65-character name is refused.
- **Share.** Build per **Share folders**. Photos → Share → Teak: "Saved to Teak" with **Add tags**, **Add a note**, **Add to folders**, **Done**; closes after 3 s untouched. Three photos: "Saved 3 items", only **Add to folders**. Signed out (`xcrun simctl keychain <device> reset`): "Sign in required".
- **Safari save.** Mac Safari (Debug, extension on) `https://example.com/safari/001` → **Teak**: "Saved to Teak"; add a tag and a note. Again: "Already in your Teak" with both. Right-click a link → **Save Link to Teak**; selected text → **Save Text to Teak**; ⌥⇧S saves the page. iPhone: popup only. Also `bun --no-env-file test apps/apple/tests/safari-popup.test.ts`.
- **Image viewer.** iPhone: tap → full screen; double-tap or pinch zooms; drag down or ✕ closes. Mac: its own window; ⌘= ⌘- ⌘0 zoom. GIFs play inline.
- **Video (Mac).** In a **Release** build (`-configuration Release`), open a video card: it shows with its controls, plays, and stops when the card closes. Debug builds can't show the crash this had.
- **Save a file.** iPhone/iPad: hold "Coral lily.webp" → **Save to Photos** → **Don't Allow**: "Photos access is off" with **Open settings**. `xcrun simctl privacy <device> grant photos-add com.praveenjuge.teak`, relaunch, again from the card's **More**: "Saved to Photos"; the newest file in the device's `data/Media/DCIM/100APPLE` has the `fileUrl`'s SHA-256. **Save to Files** → **Save**: "Saved"; ✕: nothing. An SVG or WebM card offers only **Save to Files**; a Mac only **Download**.
- **File facts.** Sizes and lengths read as on the web: "109 KB", "0:17", "1:02:05".
- **Audio seek.** 10 s memo: tap the middle: "0:05 / 0:10", plays from there; VoiceOver "Seek, 0:05 of 0:10, adjustable".
- **Links.** `xcrun simctl openurl <device> teak://card/<id>` opens it; `teak://new-note`, `teak://voice-memo` open composer and recorder; signed out: welcome only.
- **Shortcuts.** Save to Teak, Search Teak (≤20, never `#secret`), Open Card, Add to Folder, New Note, Record Voice Memo, Add Photos, Take Photo, Upload Files. Signed out: "Open Teak and sign in, then run the shortcut again."
- **Spotlight.** A title search opens the card; hidden and archived cards don't show. `Library/Application Support/Spotlight.json` lists what does (on activation, at most every 5 minutes, newest 500). Sign out: gone.
- **Widgets.** Favorites: newest first, opens the card. Quick Capture **Photos**/**Files** open pickers (`xcrun simctl openurl <device> teak://photos`). Sign out: "No favorites yet".
- **Controls.** **Add a Control** → "Teak" lists New Note, Voice Memo, Add Photos, Take Photo, Upload Files; each opens its screen.
- **Share folders.** Build with `bun run dev --status --json` URLs: `xcodebuild … TEAK_APP_API_URL=http://localhost:<backendWorker port>/api TEAK_WORKOS_URL=<emulatorOrigin> TEAK_WEB_URL=<appOrigin> TEAK_ENVIRONMENT=e2e` (UI tests take the first as `TEAK_E2E_APP_API_URL`). Share a page, **Add to folders** within 3 s, tick two → **Done**: `folderIds` has both.
- **Palette colors.** "Sunset palette" → **Add color**: `zz12` and a color already there are refused with a reason; `8e44ad` is added. Hold a swatch → **Remove color**, **Undo** re-adds at the end. No **+** at 12, no Remove at one, neither in Trash. AXe: `axe touch --down --up --delay 1.2`, `axe tap --tap-style physical`.
- **iPhone Duo.** Start the iOS 27.1 "iPhone Duo" from Device Hub (`Xcode_27.2.app/Contents/Applications/DeviceHub.app`), not `simctl boot`; build with Xcode 27.2. Closed: tabs down the right edge. Open: sidebar, 2 columns. Partly open: one column before the hinge, two after. `screenshot --display=1` outer, `--display=3` inner; tap tiles, not `openurl`.
- **Early swipe back.** iPhone in Device Hub: tap a card and, within half a second, swipe back from the left edge. Home shows its tab bar, never the card's Share, Favorite and Edit. Repeat from a folder. Use real pointer input: XCUITest's swipes are ignored while a card opens, and the accessibility tree looks right even when the wrong bar is drawn.
- **UI tests.** `TEAK_IPHONE="<iPhone>" apps/apple/scripts/ui-tests.sh ios -only-testing:TeakUITests/LibraryFlowTests` (also `ipad`; `mac` needs UI automation).
- **Update required.** `vars.MINIMUM_APPLE_APP_VERSION` = `99.0.0` in `.agents/.state/backend/e2e/wrangler.json`: "Update Teak". Restore from `apps/backend/wrangler.jsonc`: the library returns.

**Gotchas:**

- Renaming a seeded tag empties smart folders using it ("Design links", "🎨 Moodboard ✨"); rename back.
- **Undo** toasts last ~6 s.
- On iPhone/iPad a search hides the toolbar; open More first.
- Debug builds read URLs and session only from launch variables. Extensions read Info.plist build settings, so a default Debug extension says "Sign in required".
- Simulator taps lag past the share sheet's 3-second close; to see its states, `xcrun simctl io <device> recordVideo --codec h264 out.mp4` and `ffmpeg -i out.mp4 -vf "fps=3,scale=300:-1,tile=8x3" -frames:v 1 sheet.png`.
- iOS shows share extensions in its own sheet; the card can't float over the sharing app.
- The Mac Debug app shares the installed Teak's bundle id; pass `-teak.appearance`.
- `archive-mix` reaches the Free limit.

## Android app

User docs: [Android app](../../../../apps/docs/content/docs/%28apps%29/android.mdx).

- `android-v1`, `android-settings`, `android-sign-in`, `android-note-tables`, `android-tasks`, `android-pin`, `android-sort`, `android-archive`, `android-bulk`, `android-folders`, `android-revisit`, `android-tags`, `android-share`, `android-card-link-picker`, `android-empty-trash`, `android-link-edit`, `android-suggested-tags`, `android-folder-errors`, `android-hidden`, `android-card-links`, `android-rail`, `android-wallpaper-colors`, `android-pdf-viewer`, `android-tabs`, `android-library-loading`, `android-palette-colors`, `android-audio-seek`, `android-offline`, `android-widgets`, `android-update-required`, `android-done`, `android-search-facets`, `android-shared-rows`, `android-search`, `android-detail`, `android-search-operators`

**Reach it:**

- Home: search, chips, top bar Revisit, Sort, Select; long-press a tile for Select, Archive, More like this.
- Folders: "New folder" and each row's "More for <name>"; while searching, Sort has "Save as smart folder…".
- A card: the done button; "More" (Archive, More like this, Folders…, Refresh details, Move to Trash); Edit.
- Settings → Tags. Share → Teak Dev. Widget picker → Teak Dev.
- Keys on a card: E archive, D done, R refresh, F favorite. Revisit: ←/A archive, →/K keep, Space open, Z undo, Esc close.

*Driving it with adb and the Debug build.*

Preconditions:

- JDK 17+ (`JAVA_HOME=/opt/homebrew/opt/openjdk@21`), the SDK in `apps/android/local.properties`, an emulator with `-gpu host`, and `adb shell settings put secure stylus_handwriting_enabled 0`.
- E2E stack up (`.agents/.state/stack.json`: `mode: "e2e"`, `ready: true`).
- From `apps/android`, `./gradlew :app:installDebug`; from the repo root `bun --no-env-file run apps/android/scripts/e2e-session.ts` (reverses ports, fresh `e2e-android-…@example.org` account, prints `workosUserId`). After an emulator restart rerun it only if Welcome shows, but always redo `adb reverse tcp:<port> tcp:<port>` for the backendWorker, emulator and web ports.
- Seed the `sample` pack ("Before driving" in [the skill](../SKILL.md#before-driving)). No seed makes `archive-mix`, `smart-folders`, `done-states`, `hidden-mix`, `card-links`, `card-details`, `rich-sites`, `revisit-sizes`, `search-qualifiers`, `save-details` or `omnibox-titles`: make the cards by hand or report the step unreachable.
- `adb shell uiautomator dump` to find controls; `adb shell input text` (`%s` = space); `adb exec-out screencap -p`.

Steps:

- **Sort.** Every order matches the web; "Shuffle" reorders each time; end on "Newest first".
- **Opens with cards.** Wait on Folders, then open one of the first four: its cards show with no loading state. The "Favorites" and type chips start with the matches among Home's newest, then fill in.
- **Pin.** Long-press a tile → "Pin to top": a "Pinned" row above Home's grid; searching, a chip, another sort or a folder hides it. A 13th pin is refused.
- **Archive.** The "Archive" chip titles the view. Long-press "Archived design note" → "Unarchive": "Returned 1 card to the library" with "Undo".
- **Bulk.** "Select cards", two tiles, "More actions" → "Add tags…" → `verify-<run-id>`: "Added tags to 2 cards". "Add to folder…" → new name → "Create folder “…”".
- **Folders.** "Design links" shows only design links. "More for <yours>" → "Rename…"; "Delete" with "Undo" keeps its cards.
- **Done.** "A book with an ISBN-13" → "Mark as read": "Read"; `is:done ISBN` shows it. D undoes.
- **Refresh details.** More → "Refresh details": "Refreshing details. …"; R again: "This card is already refreshing. …"
- **More like this.** "Similar to <title>" lists cards like it; a card still being read says so.
- **Card links.** `tag:scenario-card-links` → "Cycle A → Cycle B": a pill, "Linked from" Cycle C. "Broken links": "Missing card" pills. Edit shows raw `[[…|teak:…]]`.
- **Card link picker.** A note → Edit → `%s[[garden`: "Link a card" shows "Garden plan" (never the note); tap, Save: a pill and a backlink. `KEYCODE_BACK` after `[[` closes it.
- **Detail rows.** `tag:scenario-card-details`: "From · example.com", "Published · Nov 20, 2023". A JPEG with EXIF via Add → "Photos & Videos" gets camera rows.
- **Empty Trash.** Trash three cards, "Empty Trash" → "This permanently deletes 3 cards and their files. This can't be undone.": empty here and on the web.
- **Link title and address.** A new title matches the web; cleared, the old one returns. More → "Edit link…" → `example.org`: "URL must use the http or https scheme"; `https://example.org/`: saved.
- **Suggested tags.** Dashed chips after the card's own tags: tap keeps one, `×` removes one; the web matches; none in Trash.
- **Settings.** "Free · N of 200 cards"; Appearance "Dark" then "Auto"; Help and docs and Privacy policy open a Custom Tab; Sign out and Delete account confirm (cancel).
- **Folder errors.** In French, "More for Design links" → "Edit search…" → `trash` → Save: the error is French.
- **Hidden.** `tag:secret`: "Shows hidden cards". Add tag "Secret" in Edit: "Hidden. Search #secret to see it."
- **Revisit.** Right keeps, ← archives, Z undoes, until "All caught up". The deck is the web's for the same view and day.
- **Tags.** Settings → Tags → "More for …": "Rename…" (an empty or 65-character name is refused), "Merge into…", "Delete…". Cleans up **Bulk**.
- **Search operators.** [search-operators](./web.md#search-operators)'s counts match the web. `design -` → "Exclude"; `design o` → "Combine" "OR".
- **Share.** `adb shell am start -a android.intent.action.SEND -t text/plain --es android.intent.extra.TEXT "https://example.com/verify-<run-id>" -n com.praveenjuge.teak.debug/com.praveenjuge.teak.feature.capture.share.ShareActivity` → "Saved"; within 6 s add a tag and a note, "Save".
- **Widgets.** Quick Capture's tiles open Add on their action (`adb shell am start -a com.praveenjuge.teak.action.PHOTOS -n com.praveenjuge.teak.debug/com.praveenjuge.teak.MainActivity`; also `ACTION_NEW_NOTE`, `ACTION_VOICE_MEMO`, `ACTION_CAMERA`, `ACTION_FILES`). Favorites: newest first within seconds. Sign out: "No favorites yet" and no `files/widgets/favorites.json` (`adb shell run-as com.praveenjuge.teak.debug ls files/widgets`).
- **Tabs.** A search survives Folders → Home; a recording survives Home → Add → Add. With suggestions open, Back hides the keyboard, then the suggestions, then leaves.
- **Library loading.** A search or pull to refresh keeps old cards under a thin bar; a failed page shows "Couldn't load more cards." with "Try again".
- **Rail.** `adb shell wm size 2560x1600 && adb shell wm density 320`: a rail, no view chips. `adb shell wm size 1200x1920`: 4 tabs. Reset (it survives reboots): `adb shell wm size reset && adb shell wm density reset`.
- **Wallpaper colors.** Off: Teak red; on: wallpaper colors (dark too, new wallpapers too, after force-stop).
- **PDF viewer.** `adb push <any multi-page>.pdf /sdcard/Download/`, Add → "Files" → "View document": pages, "Page 2 of N", "Open in another app". Unopened in airplane mode: "Couldn't open this PDF." with "Try again".
- **Palette colors.** "Citrus" → "Add color": `#ff55` and a color already there are refused; `2a9d8f` is added. Long-press → "Remove color", Undo re-adds at the end. No tile at 12 or in Trash. Dark via Settings → Appearance (`cmd uimode night yes` doesn't reach it).
- **File facts.** Sizes and lengths read as on the web: "PDF · 161 KB", "0:17", "1:02:05".
- **Audio seek.** Record ~10 s, tap the waveform's middle: "0:05 / 0:10", plays from there. TalkBack: "Seek", "0:05 of 0:10".
- **Offline.** `adb reverse` survives airplane mode, so forward host `p+1000` → `p` for each port and `adb reverse tcp:<p> tcp:<p+1000>`; offline is airplane mode plus stopping the forwarder. Online: a PDF → "Keep offline". Offline: "You're offline. Changes sync when you're back."; Archive applies at once (`no_backup/outbox.json`), the kept PDF opens; add a note. `adb shell am kill com.praveenjuge.teak.debug`, go online: within a minute `outbox.json` is gone and the web shows each change once.
- **Update required.** `vars.MINIMUM_ANDROID_APP_VERSION` = `99.0.0` in `.agents/.state/backend/e2e/wrangler.json` (rewritten each stack start), switch away and back: "Update Teak". Outbox edits wait; a share saves nothing. Restore from `apps/backend/wrangler.jsonc`: Home returns.

**Gotchas:**

- Test sign-in is Debug-only; Release has no cleartext exception.
- `uiautomator dump` hangs during animations; tap Undo by position.
- Sharing a MediaStore image via `adb shell am start` fails ("Teak couldn't read it"); use Add → "Photos & Videos".
- No seed pack sets a link price; "Price" needs a real product page.

## Browser extension

User docs: [Browser extension](../../../../apps/docs/content/docs/%28apps%29/extension.mdx).

- `ext-sign-in`, `ext-shortcut`, `ext-resave`, `ext-api-url`, `ext-errors`, `ext-tooltips`, `ext-font`, `ext-badge`, `ext-context-menu`, `ext-inline-poll`

**Reach it:**

- Toolbar icon → popup → **Sign in**.
- Alt+Shift+S (⌥⇧S); rebind at `chrome://extensions/shortcuts` (**Save this page to Teak**) or Firefox's **Manage Extension Shortcuts** (`extension.manifest.saveCommand`).
- Hover the icon for its tooltip.

**Proved by** `bunx e2e run src/extension-live/popup.e2e.ts src/extension/oauth-runtime.e2e.ts` from `e2e` (`ext-resave`, `ext-badge`).

*Driving it with Playwright, Xvfb and xdotool.*

Preconditions: dev stack and doctor pass; `bun run setup --target extension`, then `(cd apps/extension && bunx wxt build --mode development)` → `.output/chrome-mv3-dev` (never a production build); `Xvfb :99 -screen 0 1440x900x24 &`, `xdotool`, `DISPLAY=:99`; a key from `scripts/api-key.ts mint`. Scripts live outside the repo and import `node_modules/playwright-core`.

- **Launch.** Fresh profile, `Default/Preferences` = `{"extensions":{"pinned_extensions":["negnmfifahnnagnbnfppmlgfajngdpob"]}}`; `chromium.launchPersistentContext(profile, { headless: false, viewport: null, args: ["--disable-extensions-except=<build>", "--load-extension=<build>", "--window-size=1440,900"] })`; service worker from `context.serviceWorkers()`.
- **Read the icon.** In the worker: `chrome.tabs.query({ active: true, lastFocusedWindow: true })`, `chrome.action.getBadgeText({ tabId })`, `chrome.action.getTitle({ tabId })`. Picture: top 90 px of `import -window root shot.png`; video: `ffmpeg -f x11grab -framerate 15 -video_size 1440x900 -i :99 out.mp4`.
- **`ext-sign-in`.** `popup.html` → "Sign in" → the emulator's form: the window closes; "Menu" (⋯) shows the email. Set `teakOAuthCredentials`' `accessToken` to `"x".repeat(32)`: still signed in after a refresh; a dead `refreshToken` too: "Sign in".
- **`ext-shortcut`.** On `https://example.com/?verify-<run-id>=1`: `xdotool search --onlyvisible --class chromium | tail -1 | xargs -I{} xdotool windowfocus {}; xdotool key alt+shift+s`: "…" / "Saving to Teak…", then "✓" / "Saved to Teak"; two presses make one card. `chrome://version`: "!", cleared after 5 s. At 200 cards the popup says "You've reached the free limit"; with `chrome.action.openPopup` rejecting, the badge does.
- **`ext-api-url`.** Sign in on a build without `VITE_PUBLIC_API_URL`, rebuild with it set to another URL for the same deployment, keep the profile: still signed in, requests on the new URL. `apps/extension/__tests__/lib/oauthAuth.test.ts` covers the rest.
- **`ext-errors`.** Seed the sign-in (no WorkOS Connect locally): `createApiAccount` (`e2e/src/helpers/app.ts`), its `id` from `GET /v1/me`, then write `teakOAuthCredentials:<site URL>` = `{ accessToken: <key>, refreshToken: "unused", expiresAt: Date.now() + 36e5, siteUrl: <site URL>, issuer: <the emulator origin>, clientId: "client_local", userId: <id> }` and `teakOAuthOwner:<site URL>` = `<id>` (site URL `urls.apiOrigin`; emulator `urls.emulatorOrigin`). Route `/v1/me` to `locale: "de"` and `POST /v1/cards` to `route.abort("internetdisconnected")` or 429 `{ "code": "RATE_LIMITED" }`; open `popup.html` with `chrome.tabs.query` stubbed to an example.com tab: the reason, in German. Failed tags and notes show it above "Erneut versuchen", text kept.
- **`ext-tooltips`.** Seeded sign-in, German, open `popup.html` once: "In Teak speichern". `teakLocale` = `"en"`: repaints "Save to Teak" with no request. Seeded sign-ins can't save from the background; prove "✓" with a real sign-in.
- **`ext-context-menu`.** Seeded sign-in, `https://example.com/**` routed to a small page. `xdotool` `windowfocus` (not `windowactivate`), `mousemove 700 500 click 3`, click **Save Page to Teak** (find it with `import -window root`): "Page saved", also with `chrome.action.openPopup = undefined`. **Save Asset to Teak** on an image routed to `403`: "Teak couldn't download this file from the site. …"; with `content-length` over 104857600: "This file is empty or over 100 MB."; `/cat.jpg` answering `image/webp` saves as `cat.webp`.
- **`ext-font`.** `getComputedStyle(document.body).fontFamily` starts with `Allo`; `document.fonts` has `Allo` `100 900` loaded.
- **`ext-inline-poll`.** Launch the build's Chromium directly (`/opt/pw-browsers/chromium-*/chrome-linux64/chrome`, `--load-extension=<build>`, `--disable-features=DisableLoadExtensionCommandLineSwitch`, `--remote-debugging-port`) over raw CDP; count `TEAK_GET_AUTH_STATE` in the worker. `https://news.ycombinator.com/`: one per ~15 s; behind another tab: none; back: one at once.
- **`ext-page-patterns`.** Seeded sign-in, open `https://news.ycombinator.com/`: one `GET …/client-lists/v1.json` without `Authorization` or cookie, kept in `teakPagePatterns…` of `chrome.storage.local`. Set its `nextCheckAt` to 0 and reload: `If-None-Match`, 304. Blocked on a fresh profile, the buttons still show, from the built-in patterns.
- **Cleanup.** `DELETE /v1/cards/<id>` then `?permanent=true`, revoke the key, delete the profile, stop Xvfb.

**Gotchas:**

- Use a fresh profile each run: Chrome keeps an unpacked build's old worker, and `chrome.runtime.reload()` doesn't reload it.
- Only a real X key event (`xdotool`) fires an extension shortcut.
- The release bundle is minified; grep the source.
- `http://localhost` pages get 400 from the API, so the web app's tab has no badge.
- Firefox, Safari and incognito aren't reachable here; `apps/extension/__tests__/lib/savedPageCheck.test.ts` covers the incognito skip.

## Raycast

User docs: [Raycast](../../../../apps/docs/content/docs/%28apps%29/raycast.mdx).

- `ray-search`, `ray-card-actions`, `ray-folders`, `ray-random`, `ray-similar`, `ray-detail`, `ray-tags`, `ray-save`, `ray-resave`, `ray-trash-undo`, `ray-hidden`, `ray-ui`, `ray-ai`

**Reach it:**

- Raycast root search (Search Cards, Browse Tags, Quick Save…); ⌘K actions, ⌘P type menu; Raycast AI `@teak`.

**Proved by** `bunx e2e run src/journey/20-raycast-claude.e2e.ts` from `e2e` (Re-save).

*Driving it with Raycast and a Bun script.*

Preconditions:

- The E2E stack is running (never start or stop it); an emulator account with a key (`createSession` in `apps/apple/scripts/e2e-session.ts`, then `apiKeys.createUserApiKey`), seeded with `sample` ("Before driving" in [the skill](../SKILL.md#before-driving)). No seed makes `archive-mix`, `smart-folders`, `done-states` or `card-links`: make cards by hand or report the step unreachable.
- A copy of `apps/raycast` outside the monorepo with `npm ci`, so the published `teak-sdk` is used.

Steps:

- **Checks.** `bun run --cwd apps/raycast test`, `typecheck`, `lint`, `build`; in the copy `npx tsc --noEmit`, `npx ray build`, `bun test src/__tests__ --isolate`. `scripts/repo/generated-copies.test.ts` checks the generated done verbs and card link reader (`bun run generate`).
- **API calls.** A Bun script outside the repo mocks `@raycast/api` (`environment.isDevelopment: true`, `getPreferenceValues` returning the key, stub `showToast` and `open`), sets `TEAK_DEV_API_URL` to `apiOrigin`, imports the copy's `src/lib/api.ts` and calls each API function. Save what they answer to `.agents/.state/verify/<run-id>/raycast/api-proof.txt`.
- **In the Raycast app.** `bun run --cwd apps/raycast dev` (`bun run dev raycast` points it at the local backend). Open `raycast://extensions/praveenjuge/teak-raycast/<command>` (**Always Run Command** once). Send keys with `osascript -e 'tell application "System Events" to keystroke "k" using command down'` only while Raycast is frontmost. Capture with `screencapture -x -o -l<id>`, or `-R` for panels. A person finishes browser sign-in.
- **Cleanup.** Restore seeded cards, delete your smart folder and saves.

**Gotchas:**

- The dev command leaves the extension in Raycast's development list until removed.
- In the monorepo `teak-sdk` resolves to the workspace, so missing published calls fail only in the copy.
- Bursts get "Too many requests"; a second Refresh Details within a minute answers 429.
- The packs pass the free 200-card limit: save on a second account.
