# Library

Finding, organizing and acting on cards on the web: search and its operators, views, tags, folders and their rules, pinned cards, card tiles and the card dialog's actions.

## Find

User docs: [Features → Smart search](../../../../apps/docs/content/docs/features.mdx#smart-search), [Sort and share a search](../../../../apps/docs/content/docs/features.mdx#sort-and-share-a-search), [Sidebar](../../../../apps/docs/content/docs/features.mdx#sidebar).

- `find-search`: live filtering, query in `?q=` (box stops at 500 characters).
- `find-url`: the URL is the search's only record. Words, chips, types, tag, colors, date and sort read from it and write to it; a new sort, type, tag or filter is a history step, typing replaces the entry.
- `find-word-match`: a card holding the typed words is never `matchedByMeaning`.
- `find-slash`: `/` focuses search ("Find a tag" on Tags).
- `find-qualifiers`: `tag:`, `type:` (everyday words too), `is:`, `site:`, `folder:`, quoted phrases become chips.
- `find-enter`: Enter makes keyword chips and color, style and time filters; `fav`, `trash`, `archive` navigate.
- `find-clear`: "Clear all", chip remove, Backspace, "Clear filters" / "Clear search".
- `find-view`: View menu types, sorts (Newest, Oldest, Shuffle, Revisit, "Title A–Z", "Site", "Recently updated", "Recently opened"), "Save as smart folder…", and the Revisit deck.
- `find-order`: `sort=title|site|updated|opened` in the URL, the API, MCP, SDK and CLI; "Recently opened" lists cards opened in Teak, newest first, then the rest by save date.
- `find-highlights`: words in a highlight's quote or note find its link; the tile shows "Matched highlight" or "Matched note" with the passage, the word kept in view.
- `find-saved-order`: sorts and time words use when a card was last saved.
- `find-results`: "N cards match", "· M related by meaning", "Hide related".
- `find-nav`: Favorites, Archive, Trash, Tags, folders, smart folders, collapsible sidebar.
- `find-header`: at 640 px+, the search sits in a fixed middle slot.
- `find-palette`: "Search all for “…”" from two characters; localized list name.
- `find-empty`: empty states, "Did you mean …?", a "Remove …" per filter.
- `find-save-note`: "Save as a note" for a words-only miss in Everything.
- `find-live`: with the library open, a card saved elsewhere (API, MCP, another tab) shows within a second, without a reload; the page holds one WebSocket to `/api/app/live` whose first frame is a `resync`, and while it's up a processing card re-reads about every 15 s, not every 2.5 s.
- `find-search-everything`: "Search everything" for a miss in other views.

**Reach it:**

- The header combobox ("Search everything", "Search favorites", …) or `/`; Ctrl+K (⌘K); sidebar links; `g e`, `g f`, `g a`, `g t` (Trash), `g l` (Tags), `g s`.

**Proved by** `bunx e2e run src/web/search-qualifiers.e2e.ts src/web/search-url.e2e.ts src/web/revisit.e2e.ts src/web/sidebar-navigation.e2e.ts src/web/folders.e2e.ts src/web/tags.e2e.ts` from `packages/tests` (Search, Chips, Search in the URL, Revisit, Sidebar, Folder, Smart folder).

Precondition: a card holding this run's marker ([capture](./capture.md#capture) or the API).

- **Word match.** `/?q=tag%3Arecipes%20soup` (wait 10 s): "Text: Recipe idea: roasted tomato soup…" and "Link: Tomato soup - Wikipedia"; `injectFaults(page, { observe })` (`.agents/skills/verify-teak/scripts/app-api-faults.cjs`) shows neither `matchedByMeaning: true`. Same for `is:fav soup` and `tag:design bauhaus`.
- **Some of the words.** API cards "<run-id> espresso tamping guide: pull a double shot of espresso with an even tamp" and "<run-id> cappuccino guide: steam the milk and pour a latte art heart over a double shot"; a minute later (an earlier search caches an empty ranking 10 minutes), `/?q=<run-id>%20cappuccino`: espresso `matchedByMeaning: true`, cappuccino not.
- **No match.** "tag:zzzz-no-match-<run-id>": "Nothing found matching your filters", "Clear filters".
- **Did you mean.** Tag a card `kestrel-<run-id>`; `#zzzz-no-match-<run-id> kestral-<run-id>` + Enter: "Did you mean …kestrel-<run-id>…?" and a "Remove …" per chip.
- **Save as a note.** `pr8vrf<run-id> qzxwvplm` + Enter → "Save as a note": "Saved", then "1 card matches". Not offered with `?type=image`. Delete the note after.
- **Search everything.** "soup" on `/archive` + Enter → "Search everything": `/?q=soup` with chip "Remove soup" and the recipe card; Back returns to `/archive?q=soup`.
- **Closest by meaning.** `/?q=lilies` (wait 10 s): only "Coral lily.webp", "1 related by meaning"; no "Nothing found" while waiting.
- **Nonsense.** `/?q=zxqvbnm` (wait 10 s): "Nothing found" in the starter library; never "N cards match". A card whose text Teak reads from its page or file (a Wikipedia link, a PDF) and holds none of the words counts under "related by meaning", not "cards match".
- **More like this.** A card's "More like this": `?q=like:<id>`, chip "Similar to · <title>", closest cards first (a Teak starter card opens with the other Teak cards), the card itself never listed, not the whole library.
- **Results.** Marker + Enter: "N cards match" (+ "· M related by meaning"); "Hide related" → "Show related".
- **Tag chip in a card.** Tap tag `verify tag 🎉 with spaces` in a card dialog: dialog closes, chip "Remove tag verify tag 🎉 with spaces", URL `q=tag:"…"` without `card=`.
- **Types.** "type:quote": `/?type=quote`, "Remove type Quote"; checking "Palette" gives `type=quote,palette`. "type:notes" → "Remove type Text"; "type:banana" → dashed "No type named banana".
- **Suggestions.** "ty" opens "Search suggestions"; Escape closes only it.
- **View menu.** Types "Text" … "Quote", "Show all types", "Newest first", "Oldest first", "Shuffle", "Revisit", "Title A–Z", "Site", "Recently updated", "Recently opened", "Save as smart folder…". "Title A–Z" adds `&sort=title`; open a card, close it, "Recently opened" lists it first. On a settled Everything page, recording the open should not reload the grid or detail.
- **Highlight search.** Highlight a passage in a link's Read tab and note it; search a word only the quote holds: the link's tile shows "Matched highlight" and the passage; a word only the note holds shows "Matched note". "Image": `?type=image`, button "View: Image". On `/?q=design`, "Newest first" adds `&sort=newest`, kept on reload.
- **Saved order.** Needs the `ordering-saved` pack, which no seed makes ([README](./README.md), "Seeding a pack"): make the cards by hand or report it unreachable. With it, `/?tag=scenario-ordering-saved` starts "Resaved: first saved 400 days ago, saved again yesterday"; "Oldest first" reverses; "yesterday" finds only it; folders, Favorites, Archive and Trash keep the order.
- **Navigation.** Hover or focus Favorites, Tags, a manual folder, Moodboard and Settings in turn. Let the first requests finish, then open each link. Within five seconds the page should reuse those answers, including Moodboard’s filtered grid. Check Back and `g f` still show the right view.
- **Views.** Favorites: tab "Favorites · Teak". Archive: "Nothing archived. Archive a card to keep it out of your library.". Trash: "Text: Old draft I meant to throw away.".
- **First load.** Reload Everything with a populated vault, then open a visible card. The first grid can render from the server response while the sidebar fetches folders. Confirm the folders appear and open one from the sidebar. Reload a manual folder directly and check its title and cards, then open a smart folder and check its rule still filters the grid.
- **Live edits.** With Everything open in two tabs, favorite a visible text card in one. The other updates just that tile and keeps its scroll position. Undo the favorite and check both tabs.
- **Grid preview.** Save a long note with a marker near its end. The first grid response contains an excerpt. Open the note and confirm the marker is still present, then search for that marker and confirm the note appears.
- **Grid hydration.** On a signed-in reload, check that each card ID appears once. Focus a tile, resize across the column breakpoints, and open it with Enter. Escape should return focus to that same tile.
- **Load on demand.** On a fresh Everything visit, confirm Settings and the folder dialogs do not load their scripts until there is intent to open them. Open an image card, a text card, and the folder editor to check each still opens on its first use.
- **Warm visit.** Open Everything and a manual folder once, then reload with a slow library read. The same account can see its recent grid while the read runs. Sign out and check that the browser's library snapshot is gone.
- **Vault ready.** Reload Everything as an established account. The grid opens without calling `/v1/vault-setup` when `/v1/me` says setup is complete. A new vault can still poll setup until its onboarding cards arrive.
- **Tags.** `g l`: "Find a tag", "Sort: Most used", "<tag> N cards". Typing sets `/tags?q=`; no match: "No tags match “<text>”." with "Clear search". At 320 px a 64-character tag ellipsizes (`scrollWidth` ≤ window). Tag `Verify-<run-id> Casing` shows that casing; `GET $SITE/v1/tags` the lowercase key. A tag opens `/?tag=<tag>`; one `back` returns.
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

- `ops-exclude`: `-` before a word, phrase or filter; not inside a word (`to-do`) or after a colon.
- `ops-or`: uppercase `OR` matches either side; lowercase `or` is a word.
- `ops-groups`: parentheses, auto-closed, at most 4 deep.
- `ops-suggest`: "Exclude" suggestions after `-`, and `OR` after a word.
- `ops-pills`: operators become pills ("−figma", "Tag −design") kept in the URL.
- `ops-hidden`: hidden cards show only through a positive `tag:hidden`.
- `ops-smart-folders`: operators saved in a smart folder, intersected with a typed search.
- `ops-shortcuts`: the `?` sheet's "Search" group lists the syntax.
- `ops-api`: the same in `GET /v1/cards?q=`, MCP `teak_v1_search_cards` and `teak search`.

**Reach it:**

- Search box (`/`), the `?` sheet, the pack's smart folders.
- Apple and Android: `apple-search-operators` in [apple](./native-apps.md#apple-app-iphone-ipad-mac), `android-search-operators` in [android](./native-apps.md#android-app). Hints come from `packages/shared/search/suggestionHints.ts`.

**Proved by** `bunx e2e run src/web/search-operators.e2e.ts` from `packages/tests` (Exclude, Suggestions, OR and groups, Smart folders).

Preconditions: no seed makes the `search-operators` pack ([README](./README.md), "Seeding a pack"): make the cards a counted step reads by hand, or report it unreachable. The counts below assume that pack: 400 cards, folders "Inbox" and "Reading list", three smart folders.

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

- `pin-toggle`: "Pin to top" / "Unpin" in card menus, or `P`; not for archived or trashed cards.
- `pin-strip`: the "Pinned" row on Everything with Newest sort and no search or filter.
- `pin-mark`: a corner pin on pinned cards outside the row.
- `pin-reorder`: drag, or `Alt+←` / `Alt+→`, announced and kept on reload.
- `pin-limit`: a 13th pin is refused with a toast.
- `pin-lifecycle`: archive or Trash unpins; that toast's Undo re-pins in place.
- `pin-search`: `is:pinned` (`is:pin`, `is:pins`) and `-is:pinned`, suggested after `is:` on every app.
- `pin-api`: `PATCH /v1/cards/:id/pin`, `GET /v1/cards?pinned=true`, `PUT /v1/cards/pinned/order`; MCP `teak_v1_set_card_pinned`, `teak_v1_list_pinned_cards`, `teak_v1_reorder_pinned_cards`; `teak pin`, `teak cards pins`; WebMCP `teak_v1_set_card_pinned` (the same catalog tool, in the web app).
- `pin-export`: `isPinned` and `pinPosition` in exports; archive imports re-pin up to 12.

**Reach it:**

- Right-click or "More actions" on a card → "Pin to top", or `p`. Search `is:pinned`.

**Proved by** `bunx e2e run src/web/pinning.e2e.ts src/journey/03-api.e2e.ts src/journey/04-cli.e2e.ts src/journey/05-mcp.e2e.ts` from `packages/tests` (Pin from the menu, Reorder, Cap, Lifecycle, API, CLI, MCP).

Preconditions: notes `verify-<run-id> one`, `two`, `three`; for the cap, 13 more via `POST /v1/cards/bulk` (`operation: "create"`); a key from `scripts/api-key.ts mint`.

Steps:

- **Pin with P.** Focus "two", `p`; open "three", `p`, close: the row reads three, two, one.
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

- `folder-rules-edit`: "Add a rule", tags and an auto-file search.
- `folder-rules-tags`: tags for current and future cards.
- `folder-rules-autofile`: matches filed now and after AI tagging.
- `folder-rules-run-undo`: Undo on the toast and "Undo last run".
- `folder-rules-guards`: `like:`/`mood:` refused, hidden-tag warning, hand removals stick.
- `folder-rules-api`: rules in the API, CLI and MCP ([API, CLI and MCP](./api-cli-mcp.md#api-cli-and-mcp), "Folder rules").

**Reach it:**

- A folder's "Edit folder" (or sidebar "More for <name>" → "Edit…") → "Add a rule".

**Proved by** `bunx e2e run src/web/folder-rules.e2e.ts` from `packages/tests` (Tags and undo, Auto-file, Guards).

Preconditions: a local stack with the fake AI (no `bunx wrangler login`), which tags new text cards. **Auto-file** and **Guards** use the `folder-rules` pack, which no seed makes ([README](./README.md), "Seeding a pack"): make the folder by hand with the rules the step reads, or report it unreachable.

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

- `tile-note`: first line as a 17 px heading (two lines max), the rest 13 px fading out; a short note with no heading (≤80 characters) is 17 px; a clipped note names its site; empty reads "Empty note".
- `tile-quote`: one size (17 px, four lines max) after a red opening quote mark; a sourced quote names its site.
- `tile-link`: the preview image in its own shape (wider than 1.4:1 centered, taller keeps its top); no image: a gray cover with the favicon (or a globe) and address. Footer: favicon, name (the address until titled), price ("$79.00"). Notes and description only in the card view.
- `tile-document`: first-page thumbnail on gray, or a file icon and type; footer: icon, file name, type ("PDF").
- `tile-media`: a faint edge on images and videos; a video's play pill with its length ("0:29") only while hovered and playing.
- `tile-palette`: the palette's colors; a swatch widens and shows its hex on hover.
- `tile-audio`: play button, waveform, length ("0:17"), no name.
- `tile-marks`: favorite heart and done check ("Marked as read"…) in round chips at the end of a link's or document's footer, else bottom right; hover never moves them.
- `tile-states`: hover actions ("Open link", "Favorite", "More actions") top right, "Select" top left, selection and focus rings around the whole card, the processing bar, faded Trash cards; the skeleton uses the same columns.
- `tile-scroll-stable`: the next 30 cards load at the grid's end with no card jumping; after two pages, scroll several screens away and back, then open and close a tile with the keyboard. Its focus and scroll position should hold.

**Reach it:**

- Everything, any folder, Favorites, a search, or "Revisit" in the View menu (same tile, unframed). Dark mode follows Settings → Appearance or the system. No density choice.

**Proved by** `bunx e2e run src/web/card-tiles.e2e.ts src/web/grid-layout-stability.e2e.ts` from `packages/tests` (Seeded types, Scroll without shifts).

*Driving it with the e2e MCP server and the API.*

- **Link covers.** `POST /v1/cards` `{"content":"https://example.com/","tags":["verify-<run-id>"]}` (key from `scripts/api-key.ts`); `#verify-<run-id>`: a globe and "example.com", footer "Example Domain" (or the address before details).
- **Processing.** Right after the `POST`: the processing bar, up to a minute.
- **Price.** A read price shows "$…" before the marks; the local stack rarely gets one, so `Card.test.tsx` covers the cases.
- **Done and favorite.** `POST /v1/cards/<id>/done` and `PATCH /v1/cards/<id>/favorite` `{"isFavorited":true}`: the footer ends with check and heart. `F` on a note or image puts the heart bottom right (done is the open card's `D`).
- **Pinned.** `PATCH /v1/cards/<id>/pin` `{"isPinned":true}`: in "Pinned", no footer or pin mark.
- **States.** Hover, "Select", focus + ArrowRight, and video hover; screenshot with 18 px around the card (Select sits outside).

**Gotchas:**

- Link images load lazily and cards arrive in batches; scroll and wait before a screenshot.
- Link previews need the stack's Containers (x86-64 Docker or `TEAK_DEV_CONTAINERS=1`); without them links show their address as title.

## Card actions

User docs: [Features → Grid](../../../../apps/docs/content/docs/features.mdx#grid), [Archive](../../../../apps/docs/content/docs/features.mdx#archive), [Trash](../../../../apps/docs/content/docs/features.mdx#trash).

Each id's expected results are in the step named after it.

- `card-open`, `card-code-preview` (**Source file preview**), `card-details-always` (**Details stay**), `card-photo-details`, `card-saved-again`, `card-dialog-size`, `card-dialog-media-loading` (**Media placeholder**), `card-audio-length`, `card-dialog-media-resume` (**Video resume**), `grid-video-release` (**Hover video release**), `card-touch`, `card-keyboard-focus`, `card-archive`, `card-trash`, `card-restore`, `card-delete-forever`, `empty-trash`, `edit-link`, `menu-release` (**Right-click release**), `dialog-escape` (**Escape over a tooltip**), `card-favorite` (**Favorite**), `card-bulk` and `trash-bulk` (**Bulk**, **Select all**, **Trash in bulk**), `card-menu-keys` (**Keys in the menu**; keys from `lib/cardActions.ts`, run via `runMenuItemShortcut` in `lib/menuShortcuts.ts`).
- `card-dialog-layout`: no header; arrows and "Close" outside the card (**Open**, **Sidebar for a link**, **Rapid next**, **Right then left**, **Phone note**, **Done caption**). "More actions" holds only "Download" (a link with a file), "Save PDF", "More like this", "Refresh details", "Pin to top"/"Unpin" ([pinning](./library.md#pinned-cards)), "Archive", "Move to Trash". Media are named by text, description or file name, never "Image". Phones: bottom bar "Card actions" with arrows, "Favorite", "More actions" (favorite, done, "Add to folder…", copy) and the main action.
- `card-notes` (**Notes**, **Leave right after typing**, **Empty note**); `card-tags` (**Tags**, **Quick tag edits**; Teak's tags follow the card's own in the same row, dashed, with "Keep tag …" / "Remove Teak tag …" and no label above them).
- `card-folders` (**Folders section**, **Add to folder and back**, **Remove from this folder**): "Create folder “<name>”" only for a new name; at 500: "You can have up to 500 folders".
- `card-copy` (**Copy text**, **Copy image**): `cardCopyKind` in `lib/cardCopy.ts`: image → picture (SVG → link), link → link, note/quote → text, Trash → nothing; ⌘C on a Mac, Ctrl+C elsewhere, `c` in the dialog. The dialog's "Copy text" ("Copied text"), "Copy link" ("Copied link") and bulk "Copy links" ("Copied 1 link") don't retry: "Failed to copy to clipboard" / "Couldn't copy the links".
- `link-image`: "Replace image" ("Replace") in the "Image" row; "Reset to original image" ("Reset"). Over `/v1`: `POST /v1/cards/<id>/thumbnail/upload`, `PUT` or `DELETE /v1/cards/<id>/thumbnail` (answering `thumbnailChange`), and the toast's Undo `POST /v1/cards/<id>/thumbnail/undo`. "Save PDF" is `POST /v1/cards/<id>/save-pdf`.

**Reach it:**

- `tap` a card ("Text: …", "Link: …", "Quote: …", "Palette: …", "Image: …"), Enter, or `/?card=<id>`; hover buttons or `right_click`; `/archive`, `/trash`.
- Card keys `f`, `e`, `t`, `x`, Delete; dialog keys `o` (⌘↵), `c`, `d`, `n`, `t`.

**Proved by** `bunx e2e run src/web/data-layer.e2e.ts src/web/done-states.e2e.ts src/web/file-code-preview.e2e.ts src/web/trash-delete-forever.e2e.ts src/journey/09-web-product-surfaces.e2e.ts src/journey/17-empty-trash.e2e.ts` from `packages/tests` (Source file preview, Favorite, Restore, Delete forever, Empty Trash, Bulk, Done caption).

Preconditions: signed in, a marked text card ([capture](./capture.md#capture), [find](./library.md#find)). Undo anything done to seeded cards.

- **Open.** `tap` "Text: verify-<run-id> …": dialog "Note", `?card=<id>`. "Card details": type button "Note" and "Added today at <time>" on one line, then "Favorite", "Copy text", "Add to folder…", "More actions" (captions "Favorite", "Copy", "Folder", "More"). No "Notes" field; "Added …" once in the tree, no "Added" row.
- **Card intent.** Hover a card briefly or focus it with the keyboard. The card details request begins before opening. Open within five seconds and confirm the dialog uses that answer. The live notification that records the open can refresh the detail afterward.
- **Sidebar for a link.** "Bauhaus": "en.wikipedia.org · Link", textbox "Title", "Open", "Favorite", "Mark as read", "Copy link", "Add to folder…", "More actions". Scrolled to "Details", a pinned bar repeats them.
- **Rapid next.** 25 quick clicks on "Next card"'s center (or ArrowRight): the button never moves; `?card=` lands 25 on (or last, disabled). `?` opens "Keyboard shortcuts"; Escape returns.
- **Right then left.** Five marked notes, `/?q=verify-<run-id>&sort=oldest`, open the middle, type, then dispatch ArrowRight and ArrowLeft `keydown` on `[role="dialog"]` in one `page.evaluate`: ends on the start card, text saved.
- **Details stay.** `i` does nothing; no "Hide details".
- **Photo details.** Pillow: `img = Image.new("RGB", (640, 480))`, `exif = img.getexif()`, `exif[0x010F] = "Teak Camera Co"`, `exif[0x0110] = "Verify One"`, `ifd = exif.get_ifd(0x8769)`, `ifd[0x9003] = "2026:05:17 14:30:05"`, `ifd[0x8827] = 400`, `ifd[0x9011] = "+05:30"`, `img.save(path, "JPEG", exif=exif.tobytes())`; upload as `verify-<run-id>-photo.jpg`. "More details": "Camera" "Teak Camera Co Verify One", "Taken" "May 17, 2026, 02:30 PM UTC+5:30", "ISO" "400"; no location. With `timezoneId: "America/Los_Angeles"` or `"Pacific/Auckland"` ("Cloud sessions in detail", `apps/docs/content/docs/(open-source)/development.mdx`) "Taken" stays, "Added" moves.
- **Saved again.** Make the `ordering-saved` pack's cards by hand (no seed makes it) ([find](./library.md#find)); "Resaved: first saved 400 days ago, saved again yesterday": "Added" 400 days ago, "Saved again" yesterday, no "Edited"; "Two days" only "Added". Deutsch: "Erneut gespeichert".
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
- **Edit link.** Right-click a marked link → "Edit link…": "Address", "Saving a new address refreshes the card’s preview." `not a link`: "Use an http or https link."; `https://example.org/verify-<run-id>`: "Link saved. Its preview will refresh in a moment." Also the pencil beside "URL". With highlights: "Remove this link's highlights before changing its URL". None on notes, quotes, files, Trash.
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
- **Hover video release.** `/?type=video`, strip sprites: `injectFaults(page, { rewriteQuery: (name, value) => name === "GET /v1/cards/library" && value?.items ? { ...value, items: value.items.map((c) => c.type === "video" ? { ...c, updatedAt: c.updatedAt + 1, videoScrub: null } : c) } : undefined })`. Hover: one `video`; ~2 s after leaving `document.querySelectorAll("[data-card-id] video")` is empty.
- **Phone note.** 390 px: "Tags" right under a one-line note.

**Gotchas:**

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
