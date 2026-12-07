# Android app

The native Android app (`Teak Dev` in Debug) shows the web's vault: a Home grid with search, filter chips, sort, folders and smart folders, card details, Revisit, a Tags manager, and a share sheet. A Debug build signs in to the local E2E stack as a fresh emulator account.

## Sub-features

- `android-v1`: only the public API (`<base>/v1/...`, [api-cli-mcp](./api-cli-mcp.md)) and WorkOS: release via `https://teakvault.com/api`, debug from its `APP_API_URL` BuildConfig field, E2E via the local stack. Each call carries `Teak-Client: android` (`share_intent` from Share); `grep -E " /api/(app|v1)/" .agents/.state/stack.log` after a session shows `/api/v1/` only. A fresh account's first call answers `403 ACCOUNT_UNAVAILABLE`, then `POST /v1/me/bootstrap` and the call again. Nothing is pushed: other clients' changes show on return to the foreground or after its next save; a fresh link fills in while `isProcessing`.
- `android-settings`: account card ("Free · 8 of 200 cards" or "Pro · 12 cards"); Appearance, Language, Wallpaper colors, Tags; Version, Help and docs, Privacy policy, Sign out, "Made with care by @praveenjuge"; Delete account, the only red row.
- `android-sign-in`: `apps/android/scripts/e2e-session.ts`.
- `android-note-tables`, `android-tasks`: read-only GFM tables and tappable checklists; steps in [note-tables](./note-tables.md), **Native apps**.
- `android-sort`, `android-archive`, `android-bulk`, `android-folders`, `android-revisit`, `android-tags`, `android-share`, `android-card-link-picker`, `android-empty-trash`, `android-link-edit`, `android-suggested-tags`, `android-folder-errors`, `android-hidden`, `android-card-links`, `android-rail`, `android-wallpaper-colors`, `android-pdf-viewer`, `android-tabs`, `android-library-loading`, `android-palette-colors`, `android-audio-seek`, `android-offline`, `android-widgets`, `android-update-required`: the step of the same name.
- `android-done`: the verb follows the category ("Mark as read" book/article/news/research, "watched" film/TV, "listened" music/podcast, "bought" product, "cooked" recipe, "played" game, else "done"); Done and To do chips (`is:done`, `is:todo`).
- `android-search-facets`: `minimal blue #3b82f6 posters` sends `style=minimal&hue=blue&hex=%233B82F6&q=posters` to `GET /v1/cards`; quoted words and operators go as typed.
- `android-shared-rows`: `./gradlew :core:model:testDebugUnitTest` runs `packages/shared/__tests__/fixtures` (no-break space after a URL, 5 columns from 1300 dp, file-name sanitizing, type from file name, and the rows shared with the web: tags, task lists, EXIF, palette, file sizes and lengths, search suggestions, note blocks).
- `android-search`: chips "Show Archived", "Price Under 50", "Text in image …", "Mood “…”", "Similar to …"; free words and `like:`/`mood:` by meaning; "More like this".
- `android-detail`: "Refresh details", "Folders…", "From example.com", "Published", "Price", camera rows (Camera, Taken, Exposure, Aperture, Focal length, ISO).
- `android-search-operators`: `-`, `OR`, parentheses, `site:` go as typed; suggestions "Exclude", "Combine", "Filters", "Types", "Show"; see [search-operators](./search-operators.md).

## How to get to it (user POV)

- Home: search, chips, top bar Revisit, Sort, Select; long-press a tile for Select, Archive, More like this.
- Folders: "New folder" and each row's "More for <name>"; while searching, Sort has "Save as smart folder…".
- A card: the done button; "More" (Archive, More like this, Folders…, Refresh details, Move to Trash); Edit.
- Settings → Tags. Share → Teak Dev. Widget picker → Teak Dev.
- Keys on a card: E archive, D done, R refresh, F favorite. Revisit: ←/A archive, →/K keep, Space open, Z undo, Esc close.

## Driving it with adb and the Debug build

Preconditions:

- JDK 17+ (`JAVA_HOME=/opt/homebrew/opt/openjdk@21`), the SDK in `apps/android/local.properties`, an emulator with `-gpu host`, and `adb shell settings put secure stylus_handwriting_enabled 0`.
- E2E stack up (`.agents/.state/stack.json`: `mode: "e2e"`, `ready: true`).
- From `apps/android`, `./gradlew :app:installDebug`; from the repo root `bun --no-env-file run apps/android/scripts/e2e-session.ts` (reverses ports, fresh `e2e-android-…@example.org` account, prints `workosUserId`). After an emulator restart rerun it only if Welcome shows, but always redo `adb reverse tcp:<port> tcp:<port>` for the Core Worker, emulator, coreWorker and web ports.
- Seed the `sample` pack ([README](./README.md), "Seeding a pack"). No seed makes `archive-mix`, `smart-folders`, `done-states`, `hidden-mix`, `card-links`, `card-details`, `rich-sites`, `revisit-sizes`, `search-qualifiers`, `save-details` or `omnibox-titles`: make the cards by hand or report the step unreachable.
- `adb shell uiautomator dump` to find controls; `adb shell input text` (`%s` = space); `adb exec-out screencap -p`.

Steps:

- **Sort.** "Oldest first": `rv…` notes first, "Sort: oldest first"; "Shuffle" reorders each time; end on "Newest first".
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
- **Suggested by Teak.** Tap a chip ("Keep <tag>"): a tag; `×` ("Remove <tag>", `removeAiTag`) removes another; web matches; none in Trash.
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

## Gotchas

- Test sign-in is Debug-only; Release has no cleartext exception.
- `uiautomator dump` hangs during animations; tap Undo by position.
- Sharing a MediaStore image via `adb shell am start` fails ("Teak couldn't read it"); use Add → "Photos & Videos".
- No seed pack sets a link price; "Price" needs a real product page.
