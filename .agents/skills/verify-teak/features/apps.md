# Apps and extensions

## Apple app (iPhone, iPad, Mac)

User docs: [Apple apps](../../../../apps/docs/content/docs/%28apps%29/apple.mdx).

- `apple-v1`, `apple-update-required`, `apple-pin`, `apple-archive`, `apple-bulk`, `apple-sort`, `apple-folders`, `apple-done`, `apple-search`, `apple-more-like-this`, `apple-refresh`, `apple-revisit`, `apple-card-links`, `apple-card-details`, `apple-tags`, `apple-card-link-picker`, `apple-empty-trash`, `apple-trash-undo`, `apple-link-edit`, `apple-suggested-tags`, `apple-smart-folder-search`, `apple-search-operators`, `apple-image-viewer`, `apple-audio-seek`, `apple-spotlight`, `apple-controls`, `apple-palette-colors`, `apple-iphone-duo`, `apple-markdown`, `apple-hidden`, `apple-safari-save`, `apple-intents`, `apple-quick-capture-widget`, `apple-favorites-widget`, `apple-share-folders`, `apple-share-details`, `apple-share-sheet`, `apple-note-tables`, `apple-tasks`, `apple-shared-rows`, `apple-commands`

**Reach it:**

- iPhone: Home → **More** (Select, Revisit, Show, Sort, Save as smart folder…); **Folders** tab; Settings › Tags.
- iPad and Mac: sidebar (Home, Add, Favorites, Archive, Tags, Trash, Folders, Types) and the toolbar's **More**.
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
- **Bulk.** More › **Select** two ("2 selected"), folder → "Design refs": "Added 2 cards to Design refs"; heart: "Added 2 cards to favorites"; trash button trashes.
- **Sort.** More › **Shuffle**: new order, **Reshuffle**; **Newest first** restores. **Title A–Z**, **Site**, **Recently updated** and **Recently opened** match the web's order for the same cards.
- **Window size (Mac).** Resize the library window, quit and reopen: it keeps that size.
- **Pin.** Hold a tile → **Pin to top**: a "Pinned" row above Home's grid, the card out of the grid; **Unpin** returns it. A search, filter, sort other than Newest or a folder hides the row. A 13th pin: "You can pin up to 12 cards. Unpin one first." Archived and trashed cards offer no pin.
- **Highlight match.** Search a word only a link's highlight holds: the tile shows "Matched highlight" and the passage.
- **Folders.** "Design refs" shows 12 cards and its own More menu. "Design links" is `tag:design type:link`. `type:link is:fav` → **Save as smart folder…**: "Saved “…”". Hold a folder → **Rename…** / **Delete** (Undo).
- **Done.** `#scenario-done-states`: green checks. "A tv link" → **Mark as watched**: "Marked as watched", toggle "Watched". `is:todo`: only undone links.
- **Search.** Return after each. `is:to` → "To do" chip. `type:image price:<100 text:"Total due"`: "Image" chip plus word chip `price:<100 text:"Total due"`. `#secret`: "Shows hidden cards". `things i may need`: no date chip; `march`: "Mar <year>". `top 100 bad sites`: no color chip. `1234` and `２０２４` stay words.
- **Search operators.** Make the `search-operators` pack's cards by hand (no seed makes it); [search-operators](./web.md#search-operators)'s rows as `#scenario-search-operators (<row>)` match the web. `design -` → `-tag:` … "Leave out …"; `design o` → "OR · Either side matches". `type:v` → "Video" and "Audio" (by its other name, voice). `#scenario-search-operators figma last week`: last week's only.
- **More like this.** **More** → **More like this**: "Similar to: <title>".
- **Refresh.** "Refreshing details. The summary and tags update shortly."; again: "This card is already refreshing. Try again in a minute."
- **Hidden hint.** Add tag `Secret` in Edit: "Hidden. Search #secret to see it."
- **Plan link (Mac).** Make the `card-limit-199` pack's cards by hand (no seed makes it), save one note: **Upgrade…** in Account, the status bar and a capture opens `<web>/settings/plan`.
- **Revisit.** "1 of 20" with type and "Added <date>"; right → "2 of 20"; left → "3 of 20", **Undo** → "2 of 20". `#rv1` ends "All caught up", "<n> archived · <n> kept". **Undo last archive** returns to that card ("1 of <n>"). Off in Archive and Trash. The deck is the web's for the same view and day: keep a card here, reopen, and it is gone ("1 of 19"), on the web too.
- **Markdown.** ``A *italic*, ***both***, `code` and ~~gone~~ line`` plus a code block and table: styles render in Allo and SF Mono, header shading spans every column; tile "A italic, both, code and gone line". "A long note with a table" (`note-tables`) isn't blank (paragraphs over 40,000 characters split).
- **Card links.** `#scenario-backlinks hub` → "Source 60": pill "Hub with 60 backlinks" opens the hub's **Linked from**. "Broken links": three "Missing card", "Renamed after linking", RTL, CJK, emoji.
- **Card link picker.** Edit, " [[garden": "Link a card" lists "Garden plan", never the note; tap (Mac ↓ Return): `[[Garden plan|teak:<id>]] `; **Save**: pill and backlink. Escape after `[[` keeps it closed; `[[trash` empty (`GET /v1/cards/link-suggestions`).
- **Card details.** `#scenario-save-details` → "A selection from a page whose title runs to 300 characters.": "From example.org" with the page title. **Price**, **Published**, camera rows on matching cards.
- **Trash and Undo.** Hold → **Move to Trash**: no dialog, "Card moved to Trash" with **Undo** (`POST /v1/cards/{id}/restore`). Delete forever still asks.
- **Empty Trash.** Three cards; "Empty Trash" (off at `GET /v1/trash/count` 0) → "This permanently deletes 3 cards and their files. This can't be undone." ("at least 500 cards") → "Deleting 3 cards forever", empty state; the web empties. Too often: "Trash was emptied a few times just now. Try again in a minute."
- **Link title and address.** **Rename** → "Field notes": matches on the web; blank restores. "Edit link…" `example.org`: "URL must use the http or https scheme"; `https://example.org/`: "Link saved. The preview refreshes shortly."
- **Suggested tags.** Dashed chips after the card's own tags in one Tags row, no "Suggested by Teak" label: **Keep** adds it, **Remove** (`removeAiTags`) drops it, both on the web; in Trash only search.
- **Smart folder search.** Hold "Design links" → "Edit search…" (`PATCH /v1/folders/{id}`): `tag:design` → "Saved “Design links”"; `trash` → "Smart folders don't show Trash. To search for the word, put it in quotes". Restore `tag:design type:link`.
- **Tags.** Counts, hidden tags with an eye-slash. Rename "design" → "design-systems": "Renamed “design” to “design-systems”. 38 cards changed." Rename back. An empty name: "Name the tag"; 65 characters: "Tags can be at most 64 characters"; nothing renamed.
- **Share.** Build per **Share folders**. Photos → Share → Teak: "Saving to Teak…", then "Saved to Teak", green check, **Add tags**, **Add a note**, **Add to folders**, **Done**; closes after 3 s untouched (a band drains across **Done**; badge spins, then check, orange "!" or shaking red ✕). **Add tags** → **Save**; `travel, iceland`: `#iceland` finds it. Three photos: "Saved 3 items", only **Add to folders**. Signed out (`xcrun simctl keychain <device> reset`): "Sign in required", **Close**, **Open Teak**.
- **Safari save.** Mac Safari (Debug, extension on) `https://example.com/safari/001` → **Teak**: "Saved to Teak", page card, **Add tags**, **Add a note**, toolbar ✓ ("Saved to Teak"). Type `design`, Return: `PATCH /v1/cards/<id>` with `tags`; a note saves on blur. Open the popup again: "Already in your Teak" with `design` and the note; `GET /v1/cards/duplicate`, no second `POST /v1/cards`, the card keeps its place. Right-click a link → **Save Link to Teak** saves the link's address; selected text → **Save Text to Teak** makes a text card with `sourceUrl`; ⌥⇧S saves the page (icon … then ✓; signed out: "!"). iPhone: popup only, no right-click items. `bun --no-env-file test apps/apple/tests/safari-popup.test.ts` (popup on the real `popup.html` in happy-dom, and `background.js`).
- **Image viewer.** Second account, add a photo. iPhone: tap → full screen on black; double-tap zooms/fits; pinch; drag down or ✕ closes. Mac: its own window titled with the file name; ⌘= ⌘- ⌘0, double-click zooms; not restored on relaunch. GIFs play inline.
- **File facts.** Sizes and lengths read as on the web: "Coral lily.webp" → "109 KB", "Brand refresh voice memo" → "0:17"; an hour-long file reads "1:02:05".
- **Audio seek.** 10 s memo: "0:10"; tap the middle: "0:05 / 0:10", plays from 0:05; drag jumps on release; VoiceOver "Seek, 0:05 of 0:10, adjustable".
- **Links.** `xcrun simctl openurl <device> teak://card/<id>` opens it; `teak://new-note`, `teak://voice-memo` open composer and recorder; signed out: welcome only.
- **Shortcuts.** Save to Teak, Search Teak, Open Card, Add to Folder (`addCardsToFolder`), New Note, Record Voice Memo, Add Photos, Take Photo, Upload Files. **Search Teak** (`cards:searchMobileCardSummariesPaginated`, ≤20, **Include archived cards**) "In no folder" (make the `folders-one` pack's cards by hand; no seed makes it) returns them; `#secret` none. Signed out: "Open Teak and sign in, then run the shortcut again." (`log show --predicate 'eventMessage CONTAINS "NewNoteIntent"'`).
- **Spotlight.** Make the `hidden-mix` pack's cards by hand (no seed makes it); a title search opens the card; "Hidden: a favorite" finds nothing. `Library/Application Support/Spotlight.json` lists only visible cards (on activation, ≤ every 5 min, newest 500); archived ones leave. Sign out: ledger gone, `deleteSearchableItemsWithDomainIdentifiers` logged.
- **Widgets.** Favorite two, add Favorites and Quick Capture. Favorites: newest first, opens `teak://card/<id>`; unfavorite drops one. Quick Capture **Photos**/**Files** open pickers (`xcrun simctl openurl <device> teak://photos`). Sign out: "No favorites yet"; `Widgets/` leaves `xcrun simctl get_app_container <device> com.praveenjuge.teak group.com.praveenjuge.teak`.
- **Controls.** **Add a Control** → "Teak": New Note, Voice Memo, Add Photos, Take Photo, Upload Files; Voice Memo opens the recorder.
- **Share folders.** Build with `bun run dev --status --json` URLs: `xcodebuild … TEAK_APP_API_URL=http://localhost:<coreWorker port>/api TEAK_WORKOS_URL=<emulatorOrigin> TEAK_WEB_URL=<appOrigin> TEAK_ENVIRONMENT=e2e` (UI tests take it as `TEAK_E2E_APP_API_URL`; `apps/apple/scripts/e2e-session.ts` prints it). File one card into 50 folders by hand (no seed makes `card-in-50-folders`). Share a page, **Add to folders** within 3 s: "Find a folder" (`folders:listFolders`); tick two → **Done**; `GET <apiOrigin>/v1/cards/<id>` `folderIds` has both.
- **Palette colors.** "Sunset palette" → **Add color**: `zz12` "Enter a hex code, such as #FF5500"; `#ff6b6b` "#FF6B6B is already in this palette"; `8e44ad` → **Add**: "Added #8E44AD". Hold a swatch → **Remove color**: "Removed #FFA06B", **Undo** re-adds at the end. No **+** at 12, no Remove at one, neither in Trash; failure "Couldn't update the palette. Try again." AXe: `axe touch --down --up --delay 1.2`, `axe tap --tap-style physical`.
- **iPhone Duo.** Start the iOS 27.1 "iPhone Duo" from Device Hub (`Xcode_27.2.app/Contents/Applications/DeviceHub.app`) **Start** (not `simctl boot`); build with Xcode 27.2. Closed: tabs down the right edge. Open: sidebar, 2 columns. Partly open: one column before the hinge, two after. Card Info under the card beside the sidebar. `screenshot --display=1` outer, `--display=3` inner; tap tiles, not `openurl`.
- **UI tests.** `TEAK_IPHONE="<iPhone>" apps/apple/scripts/ui-tests.sh ios -only-testing:TeakUITests/LibraryFlowTests` (also `ipad`; `mac` needs UI automation).
- **Update required.** `vars.MINIMUM_APPLE_APP_VERSION` = `99.0.0` in `.agents/.state/core-worker/e2e/wrangler.json`: "Update Teak" ("This version of Teak can no longer sync your cards. Update to keep using it.", **Update** → App Store). Restore from `apps/core-worker/wrangler.jsonc`: library returns. Equal to the build's version doesn't block.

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
- From `apps/android`, `./gradlew :app:installDebug`; from the repo root `bun --no-env-file run apps/android/scripts/e2e-session.ts` (reverses ports, fresh `e2e-android-…@example.org` account, prints `workosUserId`). After an emulator restart rerun it only if Welcome shows, but always redo `adb reverse tcp:<port> tcp:<port>` for the Core Worker, emulator, coreWorker and web ports.
- Seed the `sample` pack ("Before driving" in [the skill](../SKILL.md#before-driving)). No seed makes `archive-mix`, `smart-folders`, `done-states`, `hidden-mix`, `card-links`, `card-details`, `rich-sites`, `revisit-sizes`, `search-qualifiers`, `save-details` or `omnibox-titles`: make the cards by hand or report the step unreachable.
- `adb shell uiautomator dump` to find controls; `adb shell input text` (`%s` = space); `adb exec-out screencap -p`.

Steps:

- **Sort.** "Oldest first": `rv…` notes first, "Sort: oldest first"; "Shuffle" reorders each time; "Title A–Z", "Site", "Recently updated", "Recently opened" match the web; end on "Newest first".
- **Pin.** Long-press a tile → "Pin to top": a "Pinned" row above Home's grid; "Unpin" returns it. Searching, a chip, a sort other than Newest or a folder hides the row. A 13th pin: "You can pin up to 12 cards. Unpin one first."
- **Archive.** The "Archive" chip titles the view. Long-press "Archived design note" → "Unarchive": "Returned 1 card to the library" with "Undo" (10 s).
- **Bulk.** Search "Mix", "Select cards", two tiles, "More actions" → "Add tags…" → `verify-<run-id>`: "Added tags to 2 cards"; `tag:verify-<run-id>` shows only those. "Add to folder…" → new name → "Create folder “…”": "Added 2 cards to …". The bar also has Archive/Unarchive, favorites, Move to Trash, Restore, Delete forever.
- **Folders.** "Design links" shows its search and only design links. "More for <yours>" → "Rename…"; "Delete": "Deleted “…”. Its cards are still in your library." with "Undo".
- **Done.** `is:todo` → "A book with an ISBN-13" → "Mark as read": "Read", "Marked as read"; `is:done ISBN` shows it with a check. D undoes.
- **Refresh details.** More → "Refresh details": "Refreshing details. The summary and tags update shortly."; R again: "This card is already refreshing. Try again in a minute."
- **More like this.** "Similar to <title>" lists cards like it; `/v1` ranks free words and `like:` by meaning in the same `GET /v1/cards` read. A card still being read says so ("pending").
- **Card links.** `tag:scenario-card-links` → "Cycle A → Cycle B": B's title as a pill, "Linked from" Cycle C. "Broken links": three "Missing card" pills, "Renamed after linking". Edit shows raw `[[…|teak:…]]`.
- **Card link picker.** A note → Edit → `%s[[garden`: "Link a card" shows "Garden plan" (never the note). Tap: `[[Garden plan|teak:<id>]] `. Save: a pill; "Garden plan" lists the note under "Linked from". `KEYCODE_BACK` after `[[` closes it; `[[trash` offers nothing.
- **Detail rows.** `tag:scenario-omnibox-titles` → "Omnibox note: 1 < 2 > 0, saved from a page": "From · example.com". `tag:scenario-card-details` → "Author, a distinct publisher and a date": "Published · Nov 20, 2023". A JPEG with EXIF via Add → "Photos & Videos" gets camera rows.
- **Empty Trash.** Trash three cards; on "Trash", "Empty Trash" → "This permanently deletes 3 cards and their files. This can't be undone." → "Deleting 3 cards forever", empty state, greyed button; the web empties live. Rate limit: "Trash was emptied a few times just now. Try again in a minute."; at the cap "at least 500 cards".
- **Link title and address.** Title field "Field notes", Done: preview and web match; cleared, the old title returns. More → "Edit link…" → `example.org`: "URL must use the http or https scheme"; `https://example.org/`: "Link saved. The preview refreshes shortly."
- **Suggested tags.** Dashed chips after the card's own tags in the one Tags row, no "Suggested by Teak" label. Tap a chip ("Keep <tag>"): a tag; `×` ("Remove <tag>", `removeAiTag`) removes another; web matches; none in Trash.
- **Settings.** "Free · N of 200 cards"; Appearance "Dark" then "Auto"; Help and docs, Privacy policy open a Custom Tab; Sign out and Delete account confirm (cancel); tablet: one centered column.
- **Folder errors.** Language → French; "More for Design links" → "Edit search…" → `trash` → Save: the error is French. Switch back.
- **Hidden.** `tag:secret`: "Shows hidden cards"; Tags read "Hidden. Only a search for #secret or #hidden shows this card.". Add tag "Secret" in Edit: "Hidden. Search #secret to see it." → Close → "Discard". Empty view: "Some cards are hidden…".
- **Revisit.** "Revisit": "1 of 20". Right (keep), ← ("Archived 1 card"), Z (undone), → until "All caught up" ("N archived · N kept"). The deck is the web's for the same view and day; a kept card is gone from both.
- **Tags.** Settings → Tags → "Find a tag" → "More for …": "Rename…" ("Renamed “…” to “…” · N cards changed"; empty: "Name the tag", 65 characters: "Tags can be at most 64 characters", Rename off), "Merge into…", "Delete…" ("Deleted “…”"). Cleans up **Bulk**.
- **Search operators.** Make the `search-operators` pack's cards by hand (no seed makes it); the table's counts match the web, no chips. `design -` → "Exclude" (`-tag:` "Leave out cards with a tag"); `design o` → "Combine" "OR" "Either side matches". `type:v` → "Types" "Video", "Audio". `#scenario-search-operators figma last week` lists only last week's.
- **Share.** `adb shell am start -a android.intent.action.SEND -t text/plain --es android.intent.extra.TEXT "https://example.com/verify-<run-id>" -n com.praveenjuge.teak.debug/com.praveenjuge.teak.feature.capture.share.ShareActivity` → "Saved", "Add tags and a note"; within 6 s add both, "Save": the detail shows them.
- **Widgets.** Add Quick Capture and Favorites. Each tile opens Add on its action (`adb shell am start -a com.praveenjuge.teak.action.PHOTOS -n com.praveenjuge.teak.debug/com.praveenjuge.teak.MainActivity`; also `ACTION_NEW_NOTE`, `ACTION_VOICE_MEMO`, `ACTION_CAMERA`, `ACTION_FILES`). Favorite three: newest first within seconds; unfavorite one: the next fills in. `com.praveenjuge.teak.action.OPEN_CARD --es com.praveenjuge.teak.extra.CARD_ID <id>` opens a card. Sign out: "No favorites yet"; `adb shell run-as com.praveenjuge.teak.debug ls files/widgets` lists `favorites.json` only while signed in.
- **Tabs.** A search survives Folders → Home; a recording survives Home → Add → Add. With suggestions open, Back hides the keyboard, then the suggestions, then leaves.
- **Library loading.** A search or pull to refresh keeps old cards under a thin bar; a failed page shows "Couldn't load more cards." with "Try again".
- **Rail.** `adb shell wm size 2560x1600 && adb shell wm density 320`: rail Home, Favorites, Archive, Trash, Folders, Add, Settings; no view chips. "Trash" page: no "Clear"; the "Notes" chip adds "Clear", which keeps Trash. `adb shell wm size 1200x1920`: 4 tabs, on Home. Reset (it survives reboots): `adb shell wm size reset && adb shell wm density reset`.
- **Wallpaper colors.** Off: Teak red; on: wallpaper colors (dark too, new wallpapers too, after force-stop).
- **PDF viewer.** `adb push <any multi-page>.pdf /sdcard/Download/`, Add → "Files". "View document": "Opening the PDF…", pages, "Page 2 of N" when scrolled; "Open in another app". Airplane mode, unopened: "Couldn't open this PDF." with "Try again". Markdown opens in the browser.
- **Palette colors.** "Citrus" → "Add color". `#ff55`: "Enter a hex code, such as #FF5500"; `fb5607`: "#FB5607 is already in this palette"; `2a9d8f`: "Added #2A9D8F". Long-press `#FB5607` → "Remove color": "Removed #FB5607", Undo (by position) re-adds at the end. No tile at 12 colors or in Trash; no menu at one color. Failure: "Couldn't update the palette. Try again." Dark via Settings → Appearance (`cmd uimode night yes` doesn't reach it).
- **File facts.** Sizes and lengths read as on the web: "Teak search cheat sheet.pdf" → "PDF · 161 KB" (165,108 bytes), "Brand refresh voice memo" → "0:17"; an hour-long file reads "1:02:05".
- **Audio seek.** Record ~10 s. Tap the waveform's middle: "0:05 / 0:10", plays from 0:05. Drag jumps on release. TalkBack: "Seek", "0:05 of 0:10".
- **Offline.** `adb reverse` survives airplane mode, so forward host `p+1000` → `p` for each port and `adb reverse tcp:<p> tcp:<p+1000>`; offline = airplane mode plus stopping the forwarder. Online: a PDF → "Keep offline"; `run-as … ls files/offline/<id>` lists `card.json` and `file`. Offline: after 3 s "You're offline. Changes sync when you're back."; Archive applies at once and `no_backup/outbox.json` holds it; a never-opened card says "You're offline"; the kept PDF opens. Add a note. `adb shell am kill com.praveenjuge.teak.debug`, go online: within a minute `outbox.json` is gone and the web (or `GET <apiOrigin>/v1/cards` with `archived=only`) shows each change once. Image cache names in `cache/coil3_disk_cache` are the SHA-256 of the link minus `?exp=…&sig=…`.
- **Update required.** Set `vars.MINIMUM_ANDROID_APP_VERSION` to `99.0.0` in `.agents/.state/core-worker/e2e/wrangler.json` (rewritten each stack start; reloads in seconds; `GET <apiOrigin>/v1/auth/config` shows it), switch away and back: `minimumAppVersions.android` is above `versionName`, so "Update Teak" ("This version of Teak can no longer sync your cards. Update to keep using it."), **Update** opens Play. Outbox edits wait (`UpdateGate`); a share saves nothing (`null` from `GET <apiOrigin>/v1/cards/duplicate?url=…`). Restore from `apps/core-worker/wrangler.jsonc`: Home returns.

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
- **`ext-context-menu`.** Seeded sign-in, `https://example.com/**` routed to a small page. `xdotool` `windowfocus` (not `windowactivate`), `mousemove 700 500 click 3`, click **Save Page to Teak** (find it with `import -window root`): "Page saved", `contextMenuSave.status` `success`, a `cardId`. With `chrome.action.openPopup = undefined`: saved, no popup, no `unhandledrejection`. Asset errors: route an image to `403` (plain text or an HTML page) and right-click it → **Save Asset to Teak**: "Couldn't save" / "Teak couldn't download this file from the site. Save it to your computer, then upload it here."; an image answering `content-length` over 104857600: "This file is empty or over 100 MB." (German: "Diese Datei ist leer oder größer als 100 MB."). Asset names: images at `/o/images%2Fcat.png` (`image/png`) and `/cat.jpg` answering `image/webp` both save, as `cat.png` and `cat.webp` in `POST /v1/uploads`.
- **`ext-font`.** `getComputedStyle(document.body).fontFamily` starts with `Allo`; `document.fonts` has `Allo` `100 900` loaded.
- **`ext-inline-poll`.** Launch the build's Chromium directly (`/opt/pw-browsers/chromium-*/chrome-linux64/chrome`, `--load-extension=<build>`, `--disable-features=DisableLoadExtensionCommandLineSwitch`, `--remote-debugging-port`) over raw CDP; count `TEAK_GET_AUTH_STATE` in the worker. `https://news.ycombinator.com/`: one per ~15 s. `Target.createTarget` + `Target.activateTarget` a blank tab: none in 46 s; back to HN: one at once.
- **`ext-page-patterns`.** Seeded sign-in, open `https://news.ycombinator.com/` (or route it to a page of `tr.athing.submission` rows): one `GET …/client-lists/v1.json`, no `Authorization` or cookie, then `teakPagePatterns…` in `chrome.storage.local` with `etag` and `nextCheckAt`. Edit its `patterns` so `hackernews.posts` names another class, reload: buttons sit on those rows. Set `nextCheckAt` to 0 and reload: the next request carries `If-None-Match`, answers 304. Block the request on a fresh profile: buttons still show, from the built-in patterns.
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

**Proved by** `bunx e2e run src/journey/20-raycast-claude.e2e.ts` from `packages/tests` (Re-save).

*Driving it with Raycast and a Bun script.*

Preconditions:

- The E2E stack is running (never start or stop it); an emulator account with a key (`createSession` in `apps/apple/scripts/e2e-session.ts`, then `apiKeys.createUserApiKey`), seeded with `sample` ("Before driving" in [the skill](../SKILL.md#before-driving)). No seed makes `archive-mix`, `smart-folders`, `done-states` or `card-links`: make cards by hand or report the step unreachable.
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
