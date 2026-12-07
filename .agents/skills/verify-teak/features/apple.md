# Apple app (iPhone, iPad, Mac)

The native Teak app on iPhone, iPad and Mac shows the library with search chips, a "More" menu, archive, folders and smart folders, tags, Revisit and a card view. The share extension saves first, then takes tags and a note. It shares the web app's backend, so a change here shows on the web and back.

## Sub-features

Each id's expected results are in its step; ids not named in a step are noted here.

- `apple-v1`: only the public API (`<base>/v1/...`, `Teak-Client: apple`, `share_intent` from the share sheet) and WorkOS: Release via `https://teakvault.com/api`, Debug from its `TEAK_APP_API_URL` build setting, E2E via the local stack. A new account bootstraps once (`POST /v1/me/bootstrap`) and carries on. No push: changes show on foreground or after its next save; fresh links fill in while a card's `processingStatus` is pending.
- `apple-update-required` (**Update required**): also blocks `teak://save`, Shortcuts (Save to Teak, Search Teak, Add to Folder), Mac capture HUD saves (Quick Capture, drops, clipboard, menu bar Voice Memo), the share sheet ("Couldn't save") and the Safari popup.
- `apple-archive`, `apple-bulk` (**Add Tags** max 20: "Choose at most 20 tags at a time."), `apple-sort`, `apple-folders`, `apple-done`, `apple-search`, `apple-more-like-this`, `apple-refresh`, `apple-revisit`, `apple-card-links`, `apple-card-details`, `apple-tags`, `apple-card-link-picker`, `apple-empty-trash`, `apple-trash-undo`, `apple-link-edit`, `apple-suggested-tags`, `apple-smart-folder-search`, `apple-search-operators`, `apple-image-viewer`, `apple-audio-seek`, `apple-spotlight`, `apple-controls`, `apple-palette-colors`, `apple-iphone-duo`, `apple-markdown`, `apple-hidden` (**Hidden hint**), `apple-safari-save`, `apple-intents` (**Shortcuts**), `apple-quick-capture-widget` and `apple-favorites-widget` (**Widgets**), `apple-share-details`, `apple-share-sheet` and `apple-share-folders` (**Share**, **Share folders**).
- `apple-note-tables`, `apple-tasks`: tables and tappable checklists ("Couldn't update the checklist. Try again."); steps in [note-tables](./note-tables.md), **Native apps**.
- `apple-shared-rows`: `swift test --package-path apps/apple/Packages/TeakKit` runs `packages/shared/__tests__/fixtures` ("march" stays a word, `site:例え.jp` searches `xn--r8jz45g.jp`, `#3b82f680` and `#fff.` are hex colors, 5 columns from 1300 points, and the rows shared with the web: tags, task lists, EXIF, palette, file sizes and lengths, search suggestions, note blocks).
- `apple-commands` (Mac and iPad Card menu): Archive ⌃⌘A, Mark as Done ⇧⌘D, More Like This ⇧⌘L, Refresh Details ⌥⌘R, View › Revisit ⌃⌘R.

## How to get to it (user POV)

- iPhone: Home → **More** (Select, Revisit, Show, Sort, Save as smart folder…); **Folders** tab; Settings › Tags.
- iPad and Mac: sidebar (Home, Add, Favorites, Archive, Tags, Trash, Folders, Types) and the toolbar's **More**.
- Mac: ⌘N opens Quick Capture; ⇧⌘R a floating Voice Memo recorder (close is off while audio would be lost); drops on the menu bar icon (**Settings › General › Show Teak in the menu bar**); Settings (⌘,) Account's **Upgrade…**/**Manage…** opens `<web>/settings/plan`.
- iPhone/iPad Settings: account card ("Free · 8 of 200 cards"), Appearance, Language, Tags, Version, Sign out, "Made with care by @praveenjuge", Delete account.
- A card: hold or right-click a tile; open for the done toggle and **More**. Copy: "Copied" / "Link copied".
- Any app's Share → Teak.

## Driving it with the iOS Simulator and xcodebuild

Preconditions:

- E2E stack up (`.agents/.state/stack.json`: `mode: "e2e"`, `ready: true`).
- `bun --no-env-file run apps/apple/scripts/e2e-session.ts` prints the launch environment (user id: `user.id` in base64 `TEAK_UI_TEST_SESSION`).
- `xcodebuild build -project apps/apple/Teak.xcodeproj -scheme Teak -destination "platform=iOS Simulator,name=<iPhone>" -derivedDataPath apps/apple/build/DerivedData`, `xcrun simctl install`, launch with `SIMCTL_CHILD_` variables. Mac: `-allowProvisioningUpdates`, `open -n --env K=V … Teak.app --args -teak.appearance light|dark`.
- Launch once, then seed the `sample` pack ([README](./README.md), "Seeding a pack"). No seed makes `archive-mix`, `smart-folders`, `done-states`, `hidden-mix`, `card-links`, `backlinks`, `card-details`, `save-details`, `revisit-sizes` or `search-qualifiers`: make cards by hand or report unreachable.
- Screenshots: `xcrun simctl io <device> screenshot`; Mac: only Teak's window (`screencapture -l <window id>`).

Steps:

- **Archive.** Hold a tile → **Archive**: "Archived 1 card" with **Undo**; More › Archive → **Unarchive**: "Returned 1 card to the library".
- **Bulk.** More › **Select** two ("2 selected"), folder → "Design refs": "Added 2 cards to Design refs"; heart: "Added 2 cards to favorites"; trash button trashes.
- **Sort.** More › **Shuffle**: new order, **Reshuffle**; **Newest first** restores.
- **Folders.** "Design refs" shows 12 cards and its own More menu. "Design links" is `tag:design type:link`. `type:link is:fav` → **Save as smart folder…**: "Saved “…”". Hold a folder → **Rename…** / **Delete** (Undo).
- **Done.** `#scenario-done-states`: green checks. "A tv link" → **Mark as watched**: "Marked as watched", toggle "Watched". `is:todo`: only undone links.
- **Search.** Return after each. `is:to` → "To do" chip. `type:image price:<100 text:"Total due"`: "Image" chip plus word chip `price:<100 text:"Total due"`. `#secret`: "Shows hidden cards". `things i may need`: no date chip; `march`: "Mar <year>". `top 100 bad sites`: no color chip. `1234` and `２０２４` stay words.
- **Search operators.** Make the `search-operators` pack's cards by hand (no seed makes it); [search-operators](./search-operators.md)'s rows as `#scenario-search-operators (<row>)` match the web. `design -` → `-tag:` … "Leave out …"; `design o` → "OR · Either side matches". `type:v` → "Video" and "Audio" (by its other name, voice). `#scenario-search-operators figma last week`: last week's only.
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
- **Suggested by Teak.** Dashed "Suggested by Teak" chips: **Keep** adds it, **Remove** (`removeAiTags`) drops it, both on the web; in Trash only search.
- **Smart folder search.** Hold "Design links" → "Edit search…" (`PATCH /v1/folders/{id}`): `tag:design` → "Saved “Design links”"; `trash` → "Smart folders don't show Trash. To search for the word, put it in quotes". Restore `tag:design type:link`.
- **Tags.** Counts, hidden tags with an eye-slash. Rename "design" → "design-systems": "Renamed “design” to “design-systems”. 38 cards changed." Rename back. An empty name: "Name the tag"; 65 characters: "Tags can be at most 64 characters"; nothing renamed.
- **Share.** Build per **Share folders**. Photos → Share → Teak: "Saving to Teak…", then "Saved to Teak", green check, **Add tags**, **Add a note**, **Add to folders**, **Done**; closes after 3 s untouched (a band drains across **Done**; badge spins, then check, orange "!" or shaking red ✕). **Add tags** → **Save**; `travel, iceland`: `#iceland` finds it. Three photos: "Saved 3 items", only **Add to folders**. Signed out (`xcrun simctl keychain <device> reset`): "Sign in required", **Close**, **Open Teak**.
- **Safari save.** Make the `resave` pack's cards by hand (no seed makes it) ([api-cli-mcp](./api-cli-mcp.md), **Re-save**); Mac Safari (Debug, extension on) `https://example.com/resave/060` → **Teak**: "Saved to Teak"; first in the library, out of Archive, one card (`POST /v1/cards`, no duplicate check). `bun --no-env-file test apps/apple/tests/safari-popup.test.ts`.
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

## Gotchas

- Renaming a seeded tag empties smart folders using it ("Design links", "🎨 Moodboard ✨"); rename back.
- **Undo** toasts last ~6 s.
- On iPhone/iPad a search hides the toolbar; open More first.
- Debug builds read URLs and session only from launch variables. Extensions read Info.plist build settings, so a default Debug extension says "Sign in required".
- Simulator taps lag past the share sheet's 3-second close; to see its states, `xcrun simctl io <device> recordVideo --codec h264 out.mp4` and `ffmpeg -i out.mp4 -vf "fps=3,scale=300:-1,tile=8x3" -frames:v 1 sheet.png`.
- iOS shows share extensions in its own sheet; the card can't float over the sharing app.
- The Mac Debug app shares the installed Teak's bundle id; pass `-teak.appearance`.
- `archive-mix` reaches the Free limit.
