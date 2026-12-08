# Links and reading

What a saved link offers after processing: opening it through `/open`, its saved copy, the reader, highlights, and transcripts and video facts. Features: [Opening links](#opening-links), [Saved copies of pages](#saved-copies-of-pages), [Reader view](#reader-view), [Highlights](#highlights), [Link transcripts and video facts](#link-transcripts-and-video-facts).

## Sub-features

### Opening links

On the web, every way to open a link card's page goes one path. A link with an archived copy opens a new tab at `/open/<cardId>`, which checks the page: alive or unsure goes on to the original; gone (404, 410, dead domain) shows Teak's archived copy. A link without a copy opens directly. A page found gone gets an "Archived copy" chip in the card dialog.

- `open-link-route`: `/open/<cardId>` for links with a copy; middle-click keeps the original URL.
- `open-check`: the check, cached 24 h alive and 6 h dead.
- `archive-view`: the archived-copy bar over a sandboxed copy.
- `archive-missing`: "Teak’s copy couldn’t be loaded."
- `open-unavailable`: "This card isn’t available."
- `dead-chip`: "Archived copy" chip in the dialog ("The original page was gone when last checked on <date>").

### Saved copies of pages

Every saved link gets a private copy of its page: one HTML file with text, styles, fonts and images inlined (up to 20 MB, text-only past that), made by the last card-processing step. The Chrome and Firefox extensions send the page as the browser shows it. The side panel's **Details** shows the copy's state; the API, SDK and CLI show `archive: { kind, bytes, capturedAt }`.

- `archive-row`: the Details row's states.
- `archive-retry`: 408, 425, 429 and 5xx retry three times, 30 s apart.
- `archive-server`: copies from Teak's own fetch.
- `archive-extension`: the extension's page, sensitive fields cleared.
- `archive-refresh`: "Refresh details" makes a new copy.
- `archive-api`: `archive` on cards and snapshot uploads.
- `archive-object`: served under a sandbox CSP.

### Reader view

A link whose saved copy holds an article gets a **Preview · Read** toggle in the web card dialog. **Read** shows the article as Markdown: a header (site, byline, "N min read"), the title, the article, and a footer "Saved from {host} · {date} · Open original ↗". The workflow extracts it from the saved copy and rewrites the summary from it; search, the API, MCP, SDK and CLI read it.

- `reader-toggle`: shown for links with an article; opens on Read for articles, news and research; `R` toggles.
- `reader-render`: tables, code, quotes and images render; scripts, frames and `javascript:` links are stripped.
- `reader-states`: preparing, failed to prepare, failed to load, and shortened.
- `reader-extract`: "extract article" stores Markdown and images, dropping page controls and wiki chrome.
- `reader-summary` rewrites `aiSummary` from an article of 200+ words.
- `reader-search` finds a link by a phrase only in its article.
- `reader-api`: `article` on cards and `GET /v1/cards/<id>/content?kind=article` in the API, CLI, MCP and SDK.

### Highlights

In a link's **Read** tab on the web, selecting text shows **Highlight** (a bottom bar on touch); clicking it or pressing `H` paints the passage. Clicking a highlight opens its note, and the details panel lists highlights in article order. Imports bring highlights, and the API, MCP, SDK and CLI list, add by quote, note and remove them.

- `highlight-create`: **Highlight** or `H` over a body selection, widened to whole words; `Esc` drops it.
- `highlight-touch`: a bottom bar and note sheet on touch or under 768 px.
- `highlight-note`: a popover note (up to 2,000 characters) saved on blur; **Remove highlight** with Undo.
- `highlight-merge`: overlapping selections merge into one ("Merged with an existing highlight").
- `highlight-limits`: 5,000-character quotes, 200 per card, 120 writes a minute; a failed write rolls back.
- `highlight-panel`: "Highlights · N" in Details; a click scrolls Read to it and flashes it.
- `highlight-freeze`: a highlighted link keeps its copy and article on refresh; a URL edit answers `409 CONFLICT`.
- `highlight-import`: Instapaper, Omnivore and Raindrop.io highlights import, anchored once the article is saved; Teak archives carry `highlights`.
- `highlight-api`: `GET`/`POST /v1/cards/<id>/highlights`, `PATCH`/`DELETE /v1/highlights/<id>`, MCP `teak_v1_*_highlight(s)`, SDK `highlights.*`, `teak highlights list|add|note|rm`. The web reader uses the same operations, sending the span it measured (`articleKey`, `start`, `end`).

### Link transcripts and video facts

Vimeo videos and podcast episodes are found by what's said in them: Teak keeps Vimeo captions, or a Whisper transcript of public episode audio, as the card's transcript, and the summary and tags describe it. YouTube links get facts under the title but no transcript.

- `transcript-vimeo`: captions of public or unlisted videos, any language; none for private ones.
- `transcript-podcast`: a transcript minutes after saving, from page audio, Apple Podcasts or the feed; none for Spotify or over 100 MB.
- `transcript-search`: a spoken phrase finds the card, CJK and late lines included.
- `video-facts`: Channel, Length and Uploaded under a YouTube card's title.
- `transcript-refresh`: "Refresh details" reads captions or audio again.

## How to get to it (user POV)

### Opening links

- "Open link" on a card, the dialog's title or image, or `/open/<cardId>`.

### Saved copies of pages

- A link card's **Details**; the extension (⌥⇧S); **More actions** → "Refresh details".

### Reader view

- Open a saved article's card; `R` or **Preview** switches. Search a phrase inside an article.

### Highlights

- A saved article on **Read** → select → **Highlight** or `H`.
- Settings → Import & export → Instapaper or Omnivore.

### Link transcripts and video facts

- Save a Vimeo or episode link, then search a phrase from it or open the card; "More" → "Refresh details".

## Driving it with e2e MCP, the e2e runner, curl and the CLI

### Opening links

**Proved by** `bunx e2e run src/web/dead-link.e2e.ts` from `packages/tests` (Alive or unsure, No copy).

Preconditions: seed `dead-links` ([README](./README.md), "Seeding a pack"); its links point at httpbin.org. On the E2E stack the fetcher only reaches a local server: start one that answers `/status/<code>` (e.g. `bun -e 'Bun.serve({port:4590,fetch:(r)=>new Response(null,{status:Number(new URL(r.url).pathname.split("/")[2])||200})})'`) and seed with `"origin":"http://1.1.1.1/teak-e2e-forward/4590"`. Search `#scenario-dead-links`.

- **Gone.** "Gone: 404" → "Open link": `/open/<id>` shows "Opening httpbin.org…", then the bar ("Saved Oct 19, 2026 from httpbin.org") and a frame with `sandbox` `allow-popups allow-popups-to-escape-sandbox` (no `allow-scripts`) reading "Scripts are blocked in this copy." Same for "Gone: 410", "Gone: the domain no longer exists" and "Gone, kept as text only" ("Text-only copy").
- **Cached.** Reopening within 6 hours skips "Opening…".
- **Over `/v1`.** The network log shows `POST /v1/cards/<id>/link-check` for the open, and the dialog chip reads `GET /v1/cards/<id>/link-check`; no `/app/card/linkCheck/...` call.
- **Try the original.** Loads the real 404 in the tab; Back returns. "Open in Teak" opens the card's dialog.
- **Dialog chip.** "Gone: 404" shows the chip after "httpbin.org"; the title's `href` is unchanged.
- **Unavailable.** `/open/not-a-card` and the "Gone, in Trash" card: the wordmark, "This card isn’t available.", "Back to Teak", tab "Card not available · Teak".
- **390 px, dark, keyboard.** "No longer available" with buttons under "More actions"; the frame stays white in dark; Tab reaches the bar before the frame.

### Saved copies of pages

**Proved by** `bunx e2e run src/web/link-states.e2e.ts` from `packages/tests` (States).

*Driving it with e2e MCP and the API.*

Preconditions: seed `page-archive-mix` ([README](./README.md), "Seeding a pack") for **States**; the full and text-only cards store no copy, so only their Details row is real. Without the link-fetch Container (x86-64 Docker or `TEAK_DEV_CONTAINERS=1`) a live save ends "Couldn't save a copy" / "The page couldn't be reached"; extension saves and snapshot uploads still archive.

- **Live save.** `https://example.com`: Details goes "Saving a copy…" → "Archived copy"; `GET /v1/cards/<id>` and `bun apps/cli/src/index.ts cards get <id> --json` show `archive.kind: "full"`.
- **Snapshot.** gzip a page, `POST /v1/page-snapshots/upload` with `{ "bytes": <gzip size> }`, `PUT` it to `uploadUrl` (`Content-Type: application/gzip`), `POST /v1/cards` with `url` and `pageSnapshotKey`: `archive` appears. 20 MiB + 1 answers `413 PAGE_SNAPSHOT_TOO_LARGE`; another account's key saves without it.
- **Extension.** Signed in ([Browser extension](./extensions.md#browser-extension)), fill a search box and a password field, ⌥⇧S. The stored copy (signed file URL; Local Explorer locally) has the search word, not the password.
- **Object.** The signed URL answers `Content-Security-Policy: sandbox; default-src 'none'; …` and `Cross-Origin-Resource-Policy: cross-origin`.
- **Refresh.** `archive.capturedAt` moves forward; the old object is deleted.

### Reader view

**Proved by** `bunx e2e run src/web/reader.e2e.ts` from `packages/tests` (Toggle).

*Driving it with e2e MCP and the API.*

Preconditions: seed `reader-mix` ([README](./README.md), "Seeding a pack"); no seed makes `reader-search-1000`. Without the link-fetch Container, save through `POST /v1/page-snapshots/upload` ([Saved copies of pages](./links.md#saved-copies-of-pages)).

Steps:

- **States.** In `#scenario-reader`: "The patient garden: a long read" opens on Read with images, a table that scrolls inside itself at 390 px, code and a quote; "Garden hose, 25 m" has no toggle; "An article still being prepared" shows "Preparing the article…"; "An article that couldn't be prepared" shows "Couldn't prepare this article." with **Try again**; "A page too long to keep whole" ends "Article shortened to fit."; the Arabic article reads right to left.
- **Links.** Article links open a new tab; **Open original ↗** on a card whose page is gone opens its copy via `/open/<cardId>`.
- **No page controls.** With the link fetcher, save `https://en.wikipedia.org/wiki/Bauhaus`: no "[edit]" in Read or `?kind=article`.
- **Live save.** A long article by snapshot shows "Preparing the article…", then the article without reload; `article.wordCount` appears.
- **Search.** `lantern137` and `"amber kestrel lantern" type:link` match article text only.
- **API.** `GET /v1/cards/<id>/content?kind=article` returns `kind: "article"` with `https://…/article-image/…` URLs; without `kind` an article card answers `404 NO_CONTENT`; `?kind=video` is `400 INVALID_INPUT`. `bun apps/cli/src/index.ts cards content <id> --kind article` prints it.
- **Wiki articles.** Older articles keep their Markdown until **Refresh details**. To test new extraction undeployed, run `extractArticle` locally on the saved copy (`pageArchive.storageKey`) with an `encodeImage` that returns its input, then serve it with `injectFaults(page, { rewriteQuery })` (`.agents/skills/verify-teak/scripts/app-api-faults.cjs`) pointing `articleUrl` and `articleImageUrls` at the files host with a new `textKey` and `imageKeys`, and `page.route` answering with `access-control-allow-origin: *`. "Tomato soup" shows "Food energy (per 100 g serving): 30 kcal (130 kJ)".

### Highlights

**Proved by** `bunx e2e run src/web/highlights.e2e.ts src/journey/03-api.e2e.ts src/journey/04-cli.e2e.ts` from `packages/tests` (Make one, Note, API and CLI).

*Driving it with e2e MCP and the API.*

Preconditions: seed `reader-mix` ([README](./README.md), "Seeding a pack") and wait for `article.wordCount` in `GET /v1/cards?q=%23scenario-reader&include=metadata`. No seed makes the `highlights-mix` pack: make highlights by hand or report the step unreachable. Import fixtures: `packages/tests/src/web/import-fixtures/instapaper-highlights.csv` (49 selections) and `omnivore-highlights.zip`.

Steps:

- **Whole words.** Select "ept" … "mois": the quote runs "kept" to "moisture".
- **Note across the save.** `H`, click before the write returns (throttle): a draft typed meanwhile is saved.
- **Over `/v1`.** The network log shows `POST /v1/cards/<id>/highlights` with `articleKey`, `start` and `end`, answered `201` with `source: "reader"` and `merged: false`; the note is `PATCH /v1/highlights/<id>`, Remove `DELETE`. No `/app/highlight/...` call.
- **Merge.** In the news story (12 highlights), select across two: one merged, count down by one.
- **Cap.** In "The patient garden: a long read" (200), **Highlight** is disabled: "This card has 200 highlights, the most it can hold".
- **Panel.** Tab to an item, Enter: Read scrolls and flashes it. "A sentence that is in no article at all" shows "Not found in the saved article".
- **Freeze.** On "Episode 12: The patient garden, with show notes", `archive.capturedAt` and `article` are unchanged after **Refresh details**; `PATCH /v1/cards/<id>` with a new `url` answers `409 CONFLICT`.
- **Touch.** At 390 px: bottom bar and sheet.
- **Import.** `instapaper-highlights.csv`: each panel says "Waiting for the article…" (forever locally, with no link fetcher).

### Link transcripts and video facts

**Proved by** `bunx e2e run src/web/link-states.e2e.ts` from `packages/tests` (Spoken phrase, YouTube facts).

Preconditions: seed `link-transcripts` ([README](./README.md), "Seeding a pack") for the seeded steps; search `#scenario-link-transcripts`. Live saves need the link-fetch and media Containers (x86-64 Docker or `TEAK_DEV_CONTAINERS=1` locally); Whisper is fake without `bunx wrangler login`.

- **CJK.** "こんにちは" lists "A Vimeo video with Japanese captions".
- **No transcript.** "A Spotify episode (no public audio)" has no transcript summary and no other episode's phrase finds it.
- **Live Vimeo.** Save `https://vimeo.com/76979871`; "how to make your videos" finds it; `GET /v1/cards/<id>` has `aiTranscript`, and `bun apps/cli/src/index.ts content <id>` prints it with `kind: "transcript"`.
- **Live podcast.** Save an Apple Podcasts episode (`…/id<show>?i=<episode>`): within minutes `aiTranscript` appears and the summary changes; logs show `podcast transcript` with `transcribed: true` or a reason (`no_enclosure`, `too_large`, `rate_limited`, `no_speech`, …).

## Gotchas

### Opening links

- Only clicks check pages; past 30 checks a minute opens go straight to the original.
- Unsure answers (403, 429, 5xx, timeouts, TLS, redirect loops) open the original and aren't cached.
- A 200 "not found" page or a redirect home counts as alive.
- Only the web uses `/open`; signed out it goes through sign-in and back.

### Saved copies of pages

- The copy comes after the summary, up to minutes later; a failed copy never fails the card.
- `<img>` at a private address or `file:` becomes a grey box (SSRF policy).
- JavaScript-only pages archive near-empty from the server; Safari's extension sends no page.

### Reader view

- The article comes after the saved copy: allow a minute or more.
- `reader-search-1000` has no stored Markdown, so Read fails to load; it's for search.
- Without `kind`, the content API never returns an article.

### Highlights

- Painting needs the CSS Custom Highlight API; without it highlights are only listed.
- API offsets index the reader's whitespace-collapsed text.
- Highlights aren't searched; native apps don't show them.

### Link transcripts and video facts

- YouTube serves servers no captions.
- Podcast transcripts arrive after the card looks done, with no spinner.
- Without a domain rule, `/episodes/<slug>` pages count as episodes only with `og:audio`; seeded episodes use `/podcast/` paths.
- Keyword search can't match a long CJK run (one word); meaning search may. Judge by the expected card.
- 20 episodes an hour per account; past that, "Refresh details" later.
