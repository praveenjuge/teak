# Apple and Android apps

The iPhone, iPad and Mac app and the Android app, driven against the E2E stack. They need a Mac with Xcode or the Android SDK; cloud sessions have neither.

## Apple app (iPhone, iPad, Mac)

User docs: [Apple apps](../../../../apps/docs/content/docs/%28apps%29/apple.mdx).

Each id's expected results are in its step; ids not named in a step are noted here.

- `apple-v1`: only the public API (`<base>/v1/...`, `Teak-Client: apple`, `share_intent` from the share sheet) and WorkOS: Release via `https://teakvault.com/api`, Debug from its `TEAK_APP_API_URL` build setting, E2E via the local stack. A new account bootstraps once (`POST /v1/me/bootstrap`) and carries on. No push: changes show on foreground or after its next save; fresh links fill in while a card's `processingStatus` is pending.
- `apple-update-required` (**Update required**): also blocks `teak://save`, Shortcuts (Save to Teak, Search Teak, Add to Folder), Mac capture HUD saves (Quick Capture, drops, clipboard, menu bar Voice Memo), the share sheet ("Couldn't save") and the Safari popup.
- `apple-pin` (**Pin**), `apple-archive`, `apple-bulk` (**Add Tags** max 20: "Choose at most 20 tags at a time."), `apple-sort`, `apple-folders`, `apple-done`, `apple-search`, `apple-more-like-this`, `apple-refresh`, `apple-revisit`, `apple-card-links`, `apple-card-details`, `apple-tags`, `apple-card-link-picker`, `apple-empty-trash`, `apple-trash-undo`, `apple-link-edit`, `apple-suggested-tags`, `apple-smart-folder-search`, `apple-search-operators`, `apple-image-viewer`, `apple-audio-seek`, `apple-spotlight`, `apple-controls`, `apple-palette-colors`, `apple-iphone-duo`, `apple-markdown`, `apple-hidden` (**Hidden hint**), `apple-safari-save`, `apple-intents` (**Shortcuts**), `apple-quick-capture-widget` and `apple-favorites-widget` (**Widgets**), `apple-share-details`, `apple-share-sheet` and `apple-share-folders` (**Share**, **Share folders**).
- `apple-note-tables`, `apple-tasks`: tables and tappable checklists ("Couldn't update the checklist. Try again."); steps in [note-tables](./capture.md#tables-in-notes), **Native apps**.
- `apple-shared-rows`: `swift test --package-path apps/apple/Packages/TeakKit` runs `packages/shared/__tests__/fixtures` ("march" stays a word, `site:例え.jp` searches `xn--r8jz45g.jp`, `#3b82f680` and `#fff.` are hex colors, 5 columns from 1300 points, and the rows shared with the web: tags, task lists, EXIF, palette, file sizes and lengths, search suggestions, note blocks).
- `apple-commands` (Mac and iPad Card menu): Archive ⌃⌘A, Mark as Done ⇧⌘D, More Like This ⇧⌘L, Refresh Details ⌥⌘R, View › Revisit ⌃⌘R.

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
- Launch once, then seed the `sample` pack ([README](./README.md), "Seeding a pack"). No seed makes `archive-mix`, `smart-folders`, `done-states`, `hidden-mix`, `card-links`, `backlinks`, `card-details`, `save-details`, `revisit-sizes` or `search-qualifiers`: make cards by hand or report unreachable.
- Screenshots: `xcrun simctl io <device> screenshot`; Mac: only Teak's window (`screencapture -l <window id>`).

Steps:

- **Archive.** Hold a tile → **Archive**: "Archived 1 card" with **Undo**; More › Archive → **Unarchive**: "Returned 1 card to the library".
- **Bulk.** More › **Select** two ("2 selected"), folder → "Design refs": "Added 2 cards to Design refs"; heart: "Added 2 cards to favorites"; trash button trashes.
- **Sort.** More › **Shuffle**: new order, **Reshuffle**; **Newest first** restores. **Title A–Z**, **Site**, **Recently updated** and **Recently opened** match the web's order for the same cards.
- **Pin.** Hold a tile → **Pin to top**: a "Pinned" row above Home's grid, the card out of the grid; **Unpin** returns it. A search, filter, sort other than Newest or a folder hides the row. A 13th pin: "You can pin up to 12 cards. Unpin one first." Archived and trashed cards offer no pin.
- **Highlight match.** Search a word only a link's highlight holds: the tile shows "Matched highlight" and the passage.
- **Folders.** "Design refs" shows 12 cards and its own More menu. "Design links" is `tag:design type:link`. `type:link is:fav` → **Save as smart folder…**: "Saved “…”". Hold a folder → **Rename…** / **Delete** (Undo).
- **Done.** `#scenario-done-states`: green checks. "A tv link" → **Mark as watched**: "Marked as watched", toggle "Watched". `is:todo`: only undone links.
- **Search.** Return after each. `is:to` → "To do" chip. `type:image price:<100 text:"Total due"`: "Image" chip plus word chip `price:<100 text:"Total due"`. `#secret`: "Shows hidden cards". `things i may need`: no date chip; `march`: "Mar <year>". `top 100 bad sites`: no color chip. `1234` and `２０２４` stay words.
- **Search operators.** Make the `search-operators` pack's cards by hand (no seed makes it); [search-operators](./library.md#search-operators)'s rows as `#scenario-search-operators (<row>)` match the web. `design -` → `-tag:` … "Leave out …"; `design o` → "OR · Either side matches". `type:v` → "Video" and "Audio" (by its other name, voice). `#scenario-search-operators figma last week`: last week's only.
- **More like this.** **More** → **More like this**: "Similar to: <title>".
- **Refresh.** "Refreshing details. The summary and tags update shortly."; again: "This card is already refreshing. Try again in a minute."
- **Hidden hint.** Add tag `Secret` in Edit: "Hidden. Search #secret to see it."
- **Plan link (Mac).** Make the `card-limit-199` pack's cards by hand (no seed makes it), save one note: **Upgrade…** in Account, the status bar and a capture opens `<web>/settings/plan`.
- **Revisit.** "1 of 20" with type and "Added <date>"; right → "2 of 20"; left → "3 of 20", **Undo** → "2 of 20". `#rv1` ends "All caught up", "<n> archived · <n> kept". **Undo last archive** returns to that card ("1 of <n>"). Off in Archive and Trash.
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

- `android-v1`: only the public API (`<base>/v1/...`, [api-cli-mcp](./api-cli-mcp.md#api-cli-and-mcp)) and WorkOS: release via `https://teakvault.com/api`, debug from its `APP_API_URL` BuildConfig field, E2E via the local stack. Each call carries `Teak-Client: android` (`share_intent` from Share); `grep -E " /api/(app|v1)/" .agents/.state/stack.log` after a session shows `/api/v1/` only. A fresh account's first call answers `403 ACCOUNT_UNAVAILABLE`, then `POST /v1/me/bootstrap` and the call again. Nothing is pushed: other clients' changes show on return to the foreground or after its next save; a fresh link fills in while `isProcessing`.
- `android-settings`: account card ("Free · 8 of 200 cards" or "Pro · 12 cards"); Appearance, Language, Wallpaper colors, Tags; Version, Help and docs, Privacy policy, Sign out, "Made with care by @praveenjuge"; Delete account, the only red row.
- `android-sign-in`: `apps/android/scripts/e2e-session.ts`.
- `android-note-tables`, `android-tasks`: read-only GFM tables and tappable checklists; steps in [note-tables](./capture.md#tables-in-notes), **Native apps**.
- `android-pin`, `android-sort`, `android-archive`, `android-bulk`, `android-folders`, `android-revisit`, `android-tags`, `android-share`, `android-card-link-picker`, `android-empty-trash`, `android-link-edit`, `android-suggested-tags`, `android-folder-errors`, `android-hidden`, `android-card-links`, `android-rail`, `android-wallpaper-colors`, `android-pdf-viewer`, `android-tabs`, `android-library-loading`, `android-palette-colors`, `android-audio-seek`, `android-offline`, `android-widgets`, `android-update-required`: the step of the same name.
- `android-done`: the verb follows the category ("Mark as read" book/article/news/research, "watched" film/TV, "listened" music/podcast, "bought" product, "cooked" recipe, "played" game, else "done"); Done and To do chips (`is:done`, `is:todo`).
- `android-search-facets`: `minimal blue #3b82f6 posters` sends `style=minimal&hue=blue&hex=%233B82F6&q=posters` to `GET /v1/cards`; quoted words and operators go as typed.
- `android-shared-rows`: `./gradlew :core:model:testDebugUnitTest` runs `packages/shared/__tests__/fixtures` (no-break space after a URL, 5 columns from 1300 dp, file-name sanitizing, type from file name, and the rows shared with the web: tags, task lists, EXIF, palette, file sizes and lengths, search suggestions, note blocks).
- `android-search`: chips "Show Archived", "Price Under 50", "Text in image …", "Mood “…”", "Similar to …"; free words and `like:`/`mood:` by meaning; "More like this".
- `android-detail`: "Refresh details", "Folders…", "From example.com", "Published", "Price", camera rows (Camera, Taken, Exposure, Aperture, Focal length, ISO).
- `android-search-operators`: `-`, `OR`, parentheses, `site:` go as typed; suggestions "Exclude", "Combine", "Filters", "Types", "Show"; see [search-operators](./library.md#search-operators).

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
- Seed the `sample` pack ([README](./README.md), "Seeding a pack"). No seed makes `archive-mix`, `smart-folders`, `done-states`, `hidden-mix`, `card-links`, `card-details`, `rich-sites`, `revisit-sizes`, `search-qualifiers`, `save-details` or `omnibox-titles`: make the cards by hand or report the step unreachable.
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
- **Revisit.** "Revisit": "1 of 20". Right (keep), ← ("Archived 1 card"), Z (undone), → until "All caught up" ("N archived · N kept").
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
