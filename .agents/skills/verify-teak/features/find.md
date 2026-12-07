# Find

A user finds cards by searching, narrowing with qualifiers that become removable chips, filtering by type or sort in the View menu, or browsing Favorites, Archive, Trash, Tags and folders. The command palette jumps to views, folders, cards and commands.

## Sub-features

- `find-search`: live filtering, query in `?q=` (box stops at 500 characters).
- `find-url`: the URL is the search's only record. Words, chips, types, tag, colors, date and sort read from it and write to it; a new sort, type, tag or filter is a history step, typing replaces the entry.
- `find-word-match`: a card holding the typed words is never `matchedByMeaning`.
- `find-slash`: `/` focuses search ("Find a tag" on Tags).
- `find-qualifiers`: `tag:`, `type:` (everyday words too), `is:`, `site:`, `folder:`, quoted phrases become chips.
- `find-enter`: Enter makes keyword chips and color, style and time filters; `fav`, `trash`, `archive` navigate.
- `find-clear`: "Clear all", chip remove, Backspace, "Clear filters" / "Clear search".
- `find-view`: View menu types, sorts, "Save as smart folder…", and the Revisit deck.
- `find-saved-order`: sorts and time words use when a card was last saved.
- `find-results`: "N cards match", "· M related by meaning", "Hide related".
- `find-nav`: Favorites, Archive, Trash, Tags, folders, smart folders, collapsible sidebar.
- `find-header`: at 640 px+, the search sits in a fixed middle slot.
- `find-palette`: "Search all for “…”" from two characters; localized list name.
- `find-empty`: empty states, "Did you mean …?", a "Remove …" per filter.
- `find-save-note`: "Save as a note" for a words-only miss in Everything.
- `find-search-everything`: "Search everything" for a miss in other views.

## How to get to it (user POV)

- The header combobox ("Search everything", "Search favorites", …) or `/`; Ctrl+K (⌘K); sidebar links; `g e`, `g f`, `g a`, `g t` (Trash), `g l` (Tags), `g s`.

## Driving it with e2e MCP

Precondition: a card holding this run's marker ([capture](./capture.md) or the API).

- **Search.** `/`, type the marker: `?q=` set, marked cards listed.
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
- **Chips.** Marker + Enter: "Remove <marker>" (lowercased), kept on reload. `/?q=<marker>%20-heron`: chips "<marker>", "−heron". From `/?tag=design`, Backspace removes only the last chip. "<marker> last week": `date=Last+Week`. "blue", "this week": `/?color=blue&date=This+Week`, kept on reload and Back.
- **Search in the URL.** `/?q=<marker>%20kestrel` opens chips "Remove <marker>", "Remove kestrel" and an empty box. "Remove kestrel" keeps the history length; View → "Newest first" sets `sort=newest`, "Oldest first" `sort=oldest`; Back shows `sort=newest` and its order, Forward `sort=oldest`. Typing "heron" sets `q=<marker>+heron` once typing pauses, same history length. `/?tag=design`, then Back: the earlier chips again, no tag chip. While a new search loads the grid keeps the last answer narrowed by the box, never a skeleton.
- **Tag chip in a card.** Tap tag `verify tag 🎉 with spaces` in a card dialog: dialog closes, chip "Remove tag verify tag 🎉 with spaces", URL `q=tag:"…"` without `card=`.
- **Types.** "type:quote": `/?type=quote`, "Remove type Quote"; checking "Palette" gives `type=quote,palette`. "type:notes" → "Remove type Text"; "type:banana" → dashed "No type named banana".
- **Suggestions.** "ty" opens "Search suggestions"; Escape closes only it.
- **View menu.** Types "Text" … "Quote", "Show all types", "Newest first", "Oldest first", "Shuffle", "Revisit", "Save as smart folder…". "Image": `?type=image`, button "View: Image". On `/?q=design`, "Newest first" adds `&sort=newest`, kept on reload.
- **Saved order.** Needs the `ordering-saved` pack, which no seed makes ([README](./README.md), "Seeding a pack"): make the cards by hand or report it unreachable. With it, `/?tag=scenario-ordering-saved` starts "Resaved: first saved 400 days ago, saved again yesterday"; "Oldest first" reverses; "yesterday" finds only it; folders, Favorites, Archive and Trash keep the order.
- **Revisit.** View → "Revisit": "1 of N"; Space on "Keep" → "2 of N", no dialog. One `role="status"` reads "1 of N. <card label>"; one `main`. Keys (← `A`, → `K`, Space, `Z`, Escape) match the `?` sheet. Use Keep only.
- **Views.** Favorites: tab "Favorites · Teak". Archive: "Nothing archived. Archive a card to keep it out of your library.". Trash: "Text: Old draft I meant to throw away.".
- **Tags.** `g l`: "Find a tag", "Sort: Most used", "<tag> N cards". Typing sets `/tags?q=`; no match: "No tags match “<text>”." with "Clear search". At 320 px a 64-character tag ellipsizes (`scrollWidth` ≤ window). Tag `Verify-<run-id> Casing` shows that casing; `GET $SITE/v1/tags` the lowercase key. A tag opens `/?tag=<tag>`; one `back` returns.
- **Merge and rename.** "More for <tag>" → "Merge into…": ArrowDown, Enter, Enter merges. "Rename…" to `Verify-<RUN>-T1`: "Renamed “…” to “verify-<run>-t1”".
- **Sidebar.** "Collapse sidebar": an icon rail, kept on reload; "Keep sidebar open" restores. 390 px: "Toggle sidebar" drawer. axe `region` passes. At 1440 px the search's left edge matches on `/`, `/trash`, `/tags` and folders.
- **Folder.** "Start here": `/f/<id>`, tab "Start here · Teak". `/f/doesnotexist`: "Folder not found", "Go to Everything".
- **Smart folder.** "Moodboard": locked chips `type:image type:palette` with "Edit search". A search saved as a smart folder shows the same cards.
- **Transcript.** "crowded": only "Audio: Brand refresh voice memo.m4a".
- **Palette.** Control+k: the marker lists under "Cards"; Enter opens it with `?card=<id>`. "kestral-zzzz" offers "Search all for “kestral-zzzz”". Deutsch names the list "Vorschläge".

## Gotchas

- Enter acts on color, style, time and command words; keep them out of markers.
- Nonsense words can still match a bare URL or one-line note by meaning; use `tag:zzzz-no-match-<run-id>` for an empty search. Empty word searches wait up to 6 s for meaning matches.
- API-made cards reach search after a delay; processing can rename them, so match by marker.
- Home stays mounted behind folders, so text can appear twice in the DOM; trust `observe`.
- "secret"/"hidden" cards show only when the search names the tag.
- Phones show one chip plus "+N".
