# Tables in notes

A user types `/table` in a web note to add a table with a header row, fills it with Tab, and edits rows and columns from a ⋯ menu. Tables are stored as GFM Markdown. The Apple and Android apps show tables read-only and tick checklist items from the card view.

## Sub-features

- `table-insert`: "Table" in the slash menu adds a 3×3 table after the current block.
- `table-keys`: Tab moves and adds rows, Enter moves down, Backspace removes an empty table.
- `table-menu`: ⋯ ("Table options", Alt+F10) adds and deletes rows and columns, up to 20 × 200.
- `table-paste` joins pasted lines into one cell and puts a pasted table after the table.
- `table-roundtrip` opens GFM tables unchanged and keeps aligned, ragged, quoted and listed tables literal.
- `table-tiles` shows tables on tiles as "a · b / c · d".
- `table-native`: Apple and Android show tables read-only and tick checklists (`apple-note-tables`, `apple-tasks`, `android-note-tables`, `android-tasks`).

## How to get to it (user POV)

- A text card, the composer, or Focus (⌘E) → `/table`.
- Apple and Android: open a note under `#scenario-note-tables` or `#scenario-checklists`.

## Driving it with Playwright (or e2e MCP)

Preconditions: Convex's `note-tables` pack isn't seeded locally ([README](./README.md), "Seeding a pack"): make cards by hand or report the step unreachable. Mint a key (`scripts/api-key.ts mint`) to read `GET $SITE/v1/cards/<id>`.

Steps:

- **Round-trip.** Each pack note's `content` and `updatedAt` are unchanged after opening `/?card=<id>`. "An aligned table", "A ragged table" and "A table in a quote" show literal text with no `table` role. The 20 × 200 table scrolls inside its wrapper (`document.documentElement.scrollWidth` equals the viewport).
- **Insert and fill.** Open an API note `verify-<run-id> comparison`, Enter, `/table`: "Formatting commands" offers "Table"; the first header cell is a `columnheader` not named "Header". Type `Plan`, Tab, `Price`, Tab, `Seats`, two rows; Tab in the last cell adds a row, Enter in the last row another; ⌘Z undoes it.
- **Menu.** "Table options" → "Add column right": 4 columns. Tab into it, Alt+F10, Enter, "Delete column": 3 columns.
- **Save and reopen.** `GET $SITE/v1/cards/<id>` has the marker, a blank line and a padded GFM table. The tile reads "Plan · Price · Seats / Free · $0 · 1 / …".
- **Paste.** Three lines into a cell join into one; a pasted GFM table becomes a second table; ⌘Z removes it.
- **Focus.** ⌘E in a cell opens Focus with the table; Esc twice with no change saves nothing.
- **Native apps.** As in [apple](./apple.md) or [android](./android.md), with `note-tables` and `checklists` seeded. In "Packing list" tap "Pack item 001": it ticks and drops below open items; `GET $SITE/v1/cards/<id>` shows `- [x] Pack item 001` last with other lines unchanged; the web ticks live. Offline, a tapped box flips back with "Couldn't update the checklist. Try again." Untick afterwards.
- **End to end.** `bun run --cwd packages/tests e2e src/web/note-tables.e2e.ts`.
- **Clean up.** `DELETE $SITE/v1/cards/<id>` then `?permanent=true`; the pack's by tag (`GET $SITE/v1/cards?tag=scenario-note-tables`), never by keyword.

## Gotchas

- The ⋯ menu acts on the cursor's cell: Tab into a new column before deleting it.
- The `[[` menu doesn't open in a cell.
- One aligned, ragged or nested table keeps the whole web note literal ("Checklist with a table"); native apps keep only that table literal.
