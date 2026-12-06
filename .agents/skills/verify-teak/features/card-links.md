# Card links

Typing `[[` in a note links another card, stored as `[[Title|teak:<cardId>]]` and shown as a pill with the target's current title. An open card lists the notes linking to it under "Linked from"; the API, MCP, SDK and CLI return both directions.

## Sub-features

- `link-insert` (**Insert**, **Ranking and room for Save**), `link-pills` (**Live title**, **Open**, **Missing**), `linked-from` (**Linked from**), `link-tiles` (**Tiles**, **Copy text**).
- `links-api` (**API, CLI, MCP**): `links` and `backlinks` on `GET /v1/cards/:id`, `teak_v1_get_card_links`, the SDK's `cards.links`, `teak links <id>`; not in the changes feed.

## How to get to it (user POV)

- A note, the composer, or Focus (native: Edit) → `[[` → "Link a card" ([apple](./apple.md) `apple-card-link-picker`, [android](./android.md) `android-card-link-picker`).
- Any open card → "Linked from".
- `teak links <card-id>`, `GET /v1/cards/<card-id>`, `teak_v1_get_card_links`.

## Driving it with e2e MCP

Preconditions: the `card-links` and `backlinks` packs are Convex-only ([README](./README.md), "Seeding a pack"); locally make the cards by hand or report the step unreachable. Pills and "Linked from" update within a second of a save.

Steps:

- **Insert.** Composer: "verify-<run-id> see " then "[[garden": listbox "Link a card" shows "Garden plan". Arrows move, Enter inserts the pill; "Meta+Enter" saves. "[[" then Escape leaves `[[` as text. No list inside a code block.
- **Ranking and room for Save.** With "verify-<run-id>-1" and "verify-<run-id>-12.txt", `[[verify-<run-id>-1` lists the first first. "Save" stays uncovered while the list is open (also at 390 px): the list stops above it or opens above the caret.
- **Live title.** Rename "Garden plan"'s first line to "Garden plan 2026": the pill follows. Rename it back after **Open**.
- **Open.** `click` the pill (role link): the dialog switches to "Garden plan 2026".
- **Missing.** `#scenario-card-links` → "Broken links": pills for the trashed card, "Gone" and "Someone else's" read "Missing card". Restoring "Trashed target" brings its title back; trash it again.
- **Linked from.** `#scenario-backlinks` → "Hub with 60 backlinks": 50 notes and "and more", the archived source included, the trashed one not; a row opens.
- **Tiles.** "Links to itself" reads "Links to itself: Me", no `teak:`. `garden plan` finds the linking note.
- **Copy text.** `c` on a note with a pill: "Copied text"; `navigator.clipboard.readText()` (context granted `clipboard-read`) has the title, no `[[` or `teak:`.
- **API, CLI, MCP.** With a minted key: `curl -H "Authorization: Bearer $TEAK_API_KEY" "$BASE/v1/cards/<hub-id>"`: 59 `backlinks`, `backlinksTruncated: false` for the 60-link hub; 100 and `true` for the 120-link card; `GET /v1/cards/changes?since=0` items have no `links`. `TEAK_API_URL=$BASE TEAK_API_KEY=$TEAK_API_KEY bun apps/cli/src/index.ts links <hub-id>` prints "Linked from" lines (`--json`: the four fields). MCP `teak_v1_get_card_links` matches.
- **End to end.** `bun run --cwd packages/tests e2e src/web/card-links.e2e.ts`.

## Gotchas

- Another account's card never makes a backlink; it shows "Missing card".
- Notes tagged `secret` or `hidden` never appear in "Linked from" or `backlinks`.
- A note indexes at most 500 linked cards; later pills still render.
- Tokens inside code aren't links. "```code```" on one line is inline code, so links after it count (save it, a blank line and a token via `POST /v1/cards`; `links` lists the target).
- Native apps show the raw token in Edit; their picker uses `cards:searchCardLinkSuggestions`.
- Bold or italic around a link keeps the note as literal Markdown.
