# Card actions

A user opens a card into a dialog to edit its notes, tags and folders, favorites, archives, trashes, restores or deletes it forever, or selects several for bulk actions. Every change shows in the matching view after a reload.

## Sub-features

Each id's expected results are in the step named after it.

- `card-open`, `card-code-preview` (**Source file preview**), `card-details-always` (**Details stay**), `card-photo-details`, `card-saved-again`, `card-dialog-size`, `card-dialog-media-loading` (**Media placeholder**), `card-audio-length`, `card-dialog-media-resume` (**Video resume**), `grid-video-release` (**Hover video release**), `card-touch`, `card-keyboard-focus`, `card-archive`, `card-trash`, `card-restore`, `card-delete-forever`, `empty-trash`, `edit-link`, `menu-release` (**Right-click release**), `dialog-escape` (**Escape over a tooltip**), `card-favorite` (**Favorite**), `card-bulk` and `trash-bulk` (**Bulk**, **Select all**, **Trash in bulk**), `card-menu-keys` (**Keys in the menu**; keys from `lib/cardActions.ts`, run via `runMenuItemShortcut` in `lib/menuShortcuts.ts`).
- `card-dialog-layout`: no header; arrows and "Close" outside the card (**Open**, **Sidebar for a link**, **Rapid next**, **Right then left**, **Phone note**, **Done caption**). "More actions" holds only "Download" (a link with a file), "Save PDF", "More like this", "Refresh details", "Pin to top"/"Unpin" ([pinning](./pinning.md)), "Archive", "Move to Trash". Media are named by text, description or file name, never "Image". Phones: bottom bar "Card actions" with arrows, "Favorite", "More actions" (favorite, done, "Add to folder…", copy) and the main action.
- `card-notes` (**Notes**, **Leave right after typing**, **Empty note**); `card-tags` (**Tags**, **Quick tag edits**; Teak's tags fold under "N suggested tags" with "Keep tag …" / "Remove Teak tag …").
- `card-folders` (**Folders section**, **Add to folder and back**, **Remove from this folder**): "Create folder “<name>”" only for a new name; at 500: "You can have up to 500 folders".
- `card-copy` (**Copy text**, **Copy image**): `cardCopyKind` in `lib/cardCopy.ts`: image → picture (SVG → link), link → link, note/quote → text, Trash → nothing; ⌘C on a Mac, Ctrl+C elsewhere, `c` in the dialog. The dialog's "Copy text" ("Copied text"), "Copy link" ("Copied link") and bulk "Copy links" ("Copied 1 link") don't retry: "Failed to copy to clipboard" / "Couldn't copy the links".
- `link-image`: "Replace image" ("Replace") in the "Image" row; "Reset to original image" ("Reset"). Over `/v1`: `POST /v1/cards/<id>/thumbnail/upload`, `PUT` or `DELETE /v1/cards/<id>/thumbnail` (answering `thumbnailChange`), and the toast's Undo `POST /v1/cards/<id>/thumbnail/undo`. "Save PDF" is `POST /v1/cards/<id>/save-pdf`.

## How to get to it (user POV)

- `tap` a card ("Text: …", "Link: …", "Quote: …", "Palette: …", "Image: …"), Enter, or `/?card=<id>`; hover buttons or `right_click`; `/archive`, `/trash`.
- Card keys `f`, `e`, `t`, `x`, Delete; dialog keys `o` (⌘↵), `c`, `d`, `n`, `t`.

## Driving it with e2e MCP

Preconditions: signed in, a marked text card ([capture](./capture.md), [find](./find.md)). Undo anything done to seeded cards.

- **Open.** `tap` "Text: verify-<run-id> …": dialog "Note", `?card=<id>`. "Card details": type button "Note" and "Added today at <time>" on one line, then "Favorite", "Copy text", "Add to folder…", "More actions" (captions "Favorite", "Copy", "Folder", "More"). No "Notes" field; "Added …" once in the tree, no "Added" row.
- **Sidebar for a link.** "Bauhaus": "en.wikipedia.org · Link", textbox "Title", "Open", "Favorite", "Mark as read", "Copy link", "Add to folder…", "More actions". Scrolled to "Details", a pinned bar repeats them.
- **Rapid next.** 25 quick clicks on "Next card"'s center (or ArrowRight): the button never moves; `?card=` lands 25 on (or last, disabled). `?` opens "Keyboard shortcuts"; Escape returns.
- **Right then left.** Five marked notes, `/?q=verify-<run-id>&sort=oldest`, open the middle, type, then dispatch ArrowRight and ArrowLeft `keydown` on `[role="dialog"]` in one `page.evaluate`: ends on the start card, text saved.
- **Details stay.** `i` does nothing; no "Hide details".
- **Source file preview.** Drop `packages/tests/src/web/preview-fixtures/code-preview.ts` on Everything: indentation kept, dark with syntax colors, `<script>` shown as text, also after reload (`src/web/file-code-preview.e2e.ts`).
- **Photo details.** Pillow: `img = Image.new("RGB", (640, 480))`, `exif = img.getexif()`, `exif[0x010F] = "Teak Camera Co"`, `exif[0x0110] = "Verify One"`, `ifd = exif.get_ifd(0x8769)`, `ifd[0x9003] = "2026:05:17 14:30:05"`, `ifd[0x8827] = 400`, `ifd[0x9011] = "+05:30"`, `img.save(path, "JPEG", exif=exif.tobytes())`; upload as `verify-<run-id>-photo.jpg`. "More details": "Camera" "Teak Camera Co Verify One", "Taken" "May 17, 2026, 02:30 PM UTC+5:30", "ISO" "400"; no location. With `timezoneId: "America/Los_Angeles"` or `"Pacific/Auckland"` ("Cloud sessions in detail", `apps/docs/content/docs/(open-source)/development.mdx`) "Taken" stays, "Added" moves.
- **Saved again.** Make the `ordering-saved` pack's cards by hand (no seed makes it) ([find](./find.md)); "Resaved: first saved 400 days ago, saved again yesterday": "Added" 400 days ago, "Saved again" yesterday, no "Edited"; "Two days" only "Added". Deutsch: "Erneut gespeichert".
- **Notes.** Type in "Notes", Tab: "Saved" ~2 s ("Saving…", "Couldn't save") in one `role="status"` region present before any save; kept after reload.
- **Leave right after typing.** Leave within a second (type button, tag chip, Back): text kept. Reload at once: "Leave site?"; staying saves.
- **Tags.** `verify-<run-id>-tag` + Enter: "Remove tag verify-<run-id>-tag"; survives reload; `tag:verify-<run-id>-tag` finds it.
- **Quick tag edits.** `-t1`, `-t2`, `-t3` quickly: all saved. Backspace twice in the empty box: only `-t1` left. `VERIFY-<run-id>-T1`: "Already tagged #verify-<run-id>-t1".
- **Empty note.** Clear all, Escape: "Empty notes aren't saved. The note keeps its last text." (quotes: "Empty quotes aren't saved. The quote keeps its last text.").
- **Favorite.** "Favorite" → "Unfavorite" at once, before `bulkUpdateCards` answers; "Favorites" lists it. `f` twice quickly: the second `bulkUpdateCards` leaves only after the first answers, and it ends not a favorite, never flipping back. A write that fails puts the card back (`src/web/data-layer.e2e.ts` holds and fails the request).
- **Arrows after the card leaves the view.** On `/favorites?q=verify-<run-id>`, "Unfavorite" the middle of three: ArrowRight still opens the next.
- **Same action, every surface.** Favorite via right-click, grid `f`, dialog and bulk bar: instant, all agree after reload. Same for "Archive" ("Archived 1 card") and "Move to Trash" ("Moved 1 card to Trash"), each with "Undo".
- **Touch.** `viewport: 820×1180, hasTouch: true, isMobile: true`: "More actions" always shown, no "Favorite"/"Open link", heart beside it; menu "Select", "Add tags…", "Add to folder…", "Favorite", "Pin to top", "Refresh details", "Archive", "Move to Trash", no key letters; "More for Start here" and "More for <tag>" visible. Mouse at 1440 px: hidden until hover.
- **Keys in the menu.** Right-click lists "Favorite F", "Pin to top P", "Add Tags… T", "Archive E", "Select X", "Move to Trash Del" (⌫). Each key runs and closes: "f" favorites, "t" opens "Add tags", "x" "1 card selected". Dialog "More actions" "e": "Archived 1 card", dialog closes. Bulk "More actions" "f" favorites both. Header "New": "n" composer, "u" file picker.
- **Archive.** "Archived 1 card"; `/archive` lists it; "Unarchive": "Returned 1 card to the library".
- **Trash.** "Moved 1 card to Trash"; `/trash` lists it. From the dialog the card leaves the grid before the server answers; "Undo" restores.
- **Audio length.** `type:audio`: "Brand refresh voice memo.m4a" tile and player read 0:17 (seconds rounded down; 75 minutes reads 1:15:00).
- **Copy text.** Right-click "Gift ideas…" → "Copy text": "Copied to clipboard". With the first `navigator.clipboard.writeText` rejected: still "Copied to clipboard"; two failures: "Failed to copy to clipboard".
- **Copy image.** With `clipboard-read`/`clipboard-write`, a PNG → "Copy image" or `c`: "Image copied to clipboard", `image/png` on the clipboard.
- **Focus after deleting from the dialog.** Delete: focus on the next grid card (previous if last).
- **Add to folder and back.** "Add to folder…" → "Folders"; Escape returns focus to the dialog.
- **Restore.** A Trash card: "This card is in Trash", "Restore", "Delete forever" (file cards one "Download"); no "More actions", "Favorite", "Open"; notes read-only. "Delete forever" → "Cancel": focus back. Right-click (only "Select", "Restore", "Delete forever") → "Restore": "Restored 1 card".
- **Delete forever.** Right-click → "Delete forever" → confirm "Delete this card forever?": "1 card permanently deleted".
- **Edit link.** Right-click a marked link → "Edit link…": "Address", "Saving a new address refreshes the card’s preview." `not a link`: "Use an http or https link."; `https://example.org/verify-<run-id>`: "Link saved. Its preview will refresh in a moment." Also the pencil beside "URL". With highlights: "Remove this link's highlights before changing its URL". None on notes, quotes, files, Trash.
- **Empty Trash.** Local-stack account only. "Empty Trash" → "This permanently deletes 2 cards and their files. This can’t be undone." ("1 card and its files"; "500 or more cards") → "Deleting 2 cards forever", "Trash is empty.", button disabled; `GET /v1/cards/<id>` 404; another browser empties live. `⌘K` on `/trash` lists it. Over three a minute: "Trash was emptied a few times just now. Try again in a minute."
- **Bulk.** Select two: "2 cards selected", "Archive" (grey), "More actions", "Cancel selection". "More actions": "Favorite", "Unfavorite", "Add tags…", "Remove tags…", "Copy links", "Add to folder…", "Move to folder…", "Move to Trash". The folder picker's "Close" doesn't cover "Cancel selection" at 390 px. "Move to Trash": "Moved 2 cards to Trash".
- **Keyboard focus.** Tab to a card: "Select", "Favorite", "More actions" shown; `aria-keyshortcuts` "Enter F P T E Delete X" ("Backspace" on a Mac) plus "Control+C" ("Meta+C") on text, link, image; selected: "Enter X"; Trash: "Enter Delete X"; Pinned: "Enter F P T E Delete".
- **Select all.** ⌘A (Ctrl+A off a Mac) selects every shown card, no text highlight. An `x`-selected card keeps the red ring when focused.
- **Trash in bulk.** "Cards in Trash are deleted forever after 30 days."; two selected → "Delete forever" → "Delete 2 cards forever?" → "2 cards permanently deleted".
- **Remove from this folder.** In `/f/<id>`: "Removed 1 card from <folder>" with "Undo"; not in Everything's menu.
- **Right-click release.** `mouse.down({ button: "right" })`, `mouse.up({ button: "right" })` in the lower half: menu stays, nothing runs.
- **Escape over a tooltip.** With "Favorite"'s tooltip shown, one Escape closes the dialog.
- **Dialog size.** 1440×900: a one-line note ~896×480, held while typing; over 280 characters or six lines ~1152×832. Text clears "Focus".
- **Folders section.** "Folders" above "Tags" with "In <folder>. Change folders".
- **Media placeholder.** Delay the file 3 s (`page.route`, `route.continue()`): `img[data-loading]` pulses (PDF: `[data-slot="media-loading"]`) until loaded.
- **Video resume.** `page.route` the file to `abort()` once, seek past the buffer: resumes on `?teak_retry=1` at the same second.
- **Hover video release.** `/?type=video`, strip sprites: `injectFaults(page, { rewriteQuery: (name, value) => name === "searchCardsPaginated" && value?.page ? { ...value, page: value.page.map((c) => c.type === "video" ? { ...c, updatedAt: c.updatedAt + 1, scrubKey: undefined, scrubUrl: undefined, fileMetadata: { ...c.fileMetadata, scrub: undefined } } : c) } : undefined })`. Hover: one `video`; ~2 s after leaving `document.querySelectorAll("[data-card-id] video")` is empty.
- **Phone note.** 390 px: "Tags" right under a one-line note.
- **Done caption.** "Bauhaus": captioned "Done", named "Mark as read"; `d`: "Marked as read", again undoes. Preview · Read fills the picked view in the text colour.

## Gotchas

- Scope "More actions" (every card, the dialog and the bulk bar have one) and pinned-bar duplicates.
- Hover buttons are untabbable until hovered; right-click instead.
- The dialog takes letter keys at once; click into a field before typing.
- "Empty Trash" empties the whole account's Trash, hidden and seeded included: never on a shared account without asking. Leave "Old draft I meant to throw away." in Trash.
- On `/?tag=<tag>`, the grid's tag dialog keeps the card's tags after the grid empties.
- "secret" or "hidden" hides the card ("Hidden. Search #secret to see it.").
- A tag over 64 characters: "Each tag must be at most 64 characters" (`aria-invalid="true"`, no toast); at 100: "A card can have at most 100 tags"; Tags → "Rename…": "Tags can be at most 64 characters".
- Real AI (`bunx wrangler login`) adds its own "Remove Teak tag …" chips.
- The e2e MCP browser runs in UTC; use `timezoneId` for "Taken". `fixture-exif.jpg` isn't decodable; upload a real JPEG.
- Tile previews strip Markdown: "Welcome to Teak…" reads "Save anything. Paste a link, …".
- Closing a grid-opened card goes Back (from `/settings`, open and close two: one Back lands there); a link-opened card or a search change replaces the URL.
