# Card tiles in the grid

The web grid has one layout: a 16 px gap, columns at least 168 px wide and at most five. Notes, quotes, palettes and audio are uncaptioned 4:3 tiles with a gray border. Images and videos keep their shape (3:4 to 16:9), unframed. Links and documents are framed cards with a footer: an icon, the name, one short detail (a price, a file type) and the card's marks. No card shows a pin; the Pinned row hides the footer.

## Sub-features

- `tile-note`: first line as a 17 px heading (two lines max), the rest 13 px fading out; a short note with no heading (≤80 characters) is 17 px; a clipped note names its site; empty reads "Empty note".
- `tile-quote`: one size (17 px, four lines max) after a red opening quote mark; a sourced quote names its site.
- `tile-link`: the preview image in its own shape (wider than 1.4:1 centered, taller keeps its top); no image: a gray cover with the favicon (or a globe) and address. Footer: favicon, name (the address until titled), price ("$79.00"). Notes and description only in the card view.
- `tile-document`: first-page thumbnail on gray, or a file icon and type; footer: icon, file name, type ("PDF").
- `tile-media`: a faint edge on images and videos; a video's play pill with its length ("0:29") only while hovered and playing.
- `tile-palette`: the palette's colors; a swatch widens and shows its hex on hover.
- `tile-audio`: play button, waveform, length ("0:17"), no name.
- `tile-marks`: favorite heart and done check ("Marked as read"…) in round chips at the end of a link's or document's footer, else bottom right; hover never moves them.
- `tile-states`: hover actions ("Open link", "Favorite", "More actions") top right, "Select" top left, selection and focus rings around the whole card, the processing bar, faded Trash cards; the skeleton uses the same columns.
- `tile-scroll-stable`: the next 30 cards load at the grid's end with no card jumping; an unplaced card stays hidden for that frame.

## How to get to it (user POV)

- Everything, any folder, Favorites, a search, or "Revisit" in the View menu (same tile, unframed). Dark mode follows Settings → Appearance or the system. No density choice.

## Driving it with the e2e MCP server and the API

- **Seeded types.** `observe` Everything: notes, quotes, palettes and audio have no footer; "Teak search cheat sheet.pdf" shows its name and "PDF"; "Brand refresh voice memo.m4a" only "0:17"; "Find anything in Teak.mp4" 0:29. Five columns at 1440 px with the sidebar, two at 390 px.
- **End to end.** `bun run --cwd packages/tests e2e src/web/card-tiles.e2e.ts` checks the onboarding cards' tiles: note and quote text, audio "0:17" without its name, the PDF's and link's footers, a link's hover actions, a palette swatch's hex on hover.
- **Link covers.** `POST /v1/cards` `{"content":"https://example.com/","tags":["verify-<run-id>"]}` (key from `scripts/api-key.ts`); `#verify-<run-id>`: a globe and "example.com", footer "Example Domain" (or the address before details).
- **Processing.** Right after the `POST`: the processing bar, up to a minute.
- **Price.** A read price shows "$…" before the marks; the local stack rarely gets one, so `Card.test.tsx` covers the cases.
- **Done and favorite.** `POST /v1/cards/<id>/done` and `PATCH /v1/cards/<id>/favorite` `{"isFavorited":true}`: the footer ends with check and heart. `F` on a note or image puts the heart bottom right (done is the open card's `D`).
- **Pinned.** `PATCH /v1/cards/<id>/pin` `{"isPinned":true}`: in "Pinned", no footer or pin mark.
- **Scroll without shifts.** Seed the `ordering` pack's page 0 (200 cards). Add a `layout-shift` `PerformanceObserver` before load, open `/`, wait for 30 cards in `[data-slot="card-grid"]`, `scrollIntoView` the last card twice: 60, then 90 cards, and shifts without recent input sum under 0.01. `packages/tests/src/web/grid-layout-stability.e2e.ts` runs this.
- **States.** Hover, "Select", focus + ArrowRight, and video hover; screenshot with 18 px around the card (Select sits outside).

## Gotchas

- Link images load lazily and cards arrive in batches; scroll and wait before a screenshot.
- Link previews need the stack's Containers (x86-64 Docker or `TEAK_DEV_CONTAINERS=1`); without them links show their address as title.
