# Highlights

In a link's **Read** tab on the web, selecting text shows **Highlight** (a bottom bar on touch); clicking it or pressing `H` paints the passage. Clicking a highlight opens its note, and the details panel lists highlights in article order. Imports bring highlights, and the API, MCP, SDK and CLI list, add by quote, note and remove them.

## Sub-features

- `highlight-create`: **Highlight** or `H` over a body selection, widened to whole words; `Esc` drops it.
- `highlight-touch`: a bottom bar and note sheet on touch or under 768 px.
- `highlight-note`: a popover note (up to 2,000 characters) saved on blur; **Remove highlight** with Undo.
- `highlight-merge`: overlapping selections merge into one ("Merged with an existing highlight").
- `highlight-limits`: 5,000-character quotes, 200 per card, 120 writes a minute; a failed write rolls back.
- `highlight-panel`: "Highlights · N" in Details; a click scrolls Read to it and flashes it.
- `highlight-freeze`: a highlighted link keeps its copy and article on refresh; a URL edit answers `409 CONFLICT`.
- `highlight-import`: Instapaper, Omnivore and Raindrop.io highlights import, anchored once the article is saved; Teak archives carry `highlights`.
- `highlight-api`: `GET`/`POST /v1/cards/<id>/highlights`, `PATCH`/`DELETE /v1/highlights/<id>`, MCP `teak_v1_*_highlight(s)`, SDK `highlights.*`, `teak highlights list|add|note|rm`. The web reader uses the same operations, sending the span it measured (`articleKey`, `start`, `end`).

## How to get to it (user POV)

- A saved article on **Read** → select → **Highlight** or `H`.
- Settings → Import & export → Instapaper or Omnivore.

## Driving it with e2e MCP and the API

Preconditions: seed `reader-mix` ([README](./README.md), "Seeding a pack") and wait for `article.wordCount` in `GET /v1/cards?q=%23scenario-reader&include=metadata`. No seed makes the `highlights-mix` pack: make highlights by hand or report the step unreachable. Import fixtures: `packages/tests/src/web/import-fixtures/instapaper-highlights.csv` (49 selections) and `omnivore-highlights.zip`.

Steps:

- **Make one.** In "Mulch depth and soil moisture in small plots", select "kept 31% more moisture in July", `H`: painted, "Highlights · 2".
- **Whole words.** Select "ept" … "mois": the quote runs "kept" to "moisture".
- **Note.** Click it, type, click away, reload: the note is in the panel. Remove: Undo restores it.
- **Note across the save.** `H`, click before the write returns (throttle): a draft typed meanwhile is saved.
- **Over `/v1`.** The network log shows `POST /v1/cards/<id>/highlights` with `articleKey`, `start` and `end`, answered `201` with `source: "reader"` and `merged: false`; the note is `PATCH /v1/highlights/<id>`, Remove `DELETE`. No `/app/highlight/...` call.
- **Merge.** In the news story (12 highlights), select across two: one merged, count down by one.
- **Cap.** In "The patient garden: a long read" (200), **Highlight** is disabled: "This card has 200 highlights, the most it can hold".
- **Panel.** Tab to an item, Enter: Read scrolls and flashes it. "A sentence that is in no article at all" shows "Not found in the saved article".
- **Freeze.** On "Episode 12: The patient garden, with show notes", `archive.capturedAt` and `article` are unchanged after **Refresh details**; `PATCH /v1/cards/<id>` with a new `url` answers `409 CONFLICT`.
- **Touch.** At 390 px: bottom bar and sheet.
- **Import.** `instapaper-highlights.csv`: each panel says "Waiting for the article…" (forever locally, with no link fetcher).
- **API and CLI.** `POST /v1/cards/<research id>/highlights` `{"quote":"KEPT 31%  more moisture\nin july"}` answers `201` with the article's exact text, its `start`, `end` and `articleKey`; an absent quote `422 QUOTE_NOT_FOUND`; a product card `409 NO_ARTICLE`; another account's id `404`. `bun apps/cli/src/index.ts highlights list <id>` prints `<id>  <quote>` lines.

## Gotchas

- Painting needs the CSS Custom Highlight API; without it highlights are only listed.
- API offsets index the reader's whitespace-collapsed text.
- Highlights aren't searched; native apps don't show them.
