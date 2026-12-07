# Capture

The composer at the top of Everything saves a note, link, quote or hex color; Teak picks the card type, and background processing fills in link titles, palettes, tags and summaries. The sidebar "New" menu also uploads files and records audio.

## Sub-features

Each id's expected results are in its step.

- `capture-text`, `capture-link`, `capture-quote`, `capture-palette` (**Text**, **Link**, **Quote**, **Palette**); `capture-resave` (**Save a link again**); `capture-paste-links` (**Paste a list of links**); `capture-focus` (**Focus editor**); `capture-upload` (**Upload**, **Paste an image**, **File links**); `capture-audio` (**Record audio**; a failed save stays to retry or download, [errors](./errors.md)).
- `capture-draft` (**Draft**, **Esc**): kept per account across reloads and pages; N from a page without a composer opens Everything with it focused.
- `capture-new-menu`, `capture-narrow` (**New menu**, **Phones and narrow windows**): a recording from the drawer's menu keeps going after it closes.
- `capture-composer-focus`: the focused composer has the `--ring` colour (3 px soft ring), not brand red.
- `capture-composer-search`: only on Everything with no search or filter; `N` during a search goes to `/` and focuses it.

## How to get to it (user POV)

- Textbox "Markdown content" at the top of `/`; `N` focuses it (elsewhere `/?compose=1`), `U` uploads, `R` records.
- Sidebar "New" ("+" when collapsed); phones: the header's "+" "New" (not on Trash).
- Ctrl+K: "New note", "Upload files".

## Driving it with e2e MCP

Preconditions: signed in on `/` ([sign-in](./sign-in.md)), grid loaded, no card with this run's marker.

- **Text.** "verify-<run-id> text note" → "Save" (or Control+Enter): composer clears, "Saved", "Text: verify-<run-id> text note"; after reload a marker search ([find](./find.md)) lists it and opens dialog "Note" with `?card=<id>`.
- **Link.** "https://example.com/?verify-<run-id>": "Link saved", a "Link:" card named by the URL, then the page title.
- **Save a link again.** Again or `http://www.example.com/?verify-<run-id>&utm_source=x`: "Already in Teak · Moved to the top" with "Open", still one card, first. Archived: "Already in Teak · Moved back from Archive". Trashed: nothing saved, text kept, "This link is in Trash" → "Restore": "Restored from Trash · Moved to the top".
- **Paste a list of links.** Paste (`ClipboardEvent` `text/plain`, like `pasteMarkdown` in `packages/tests/src/web/editor-library.ts`) `https://example.com/verify-<run-id>/1` … `/12`: "Save 12 links" (101+: "Save first 100 links") → "Saving links · 8 of 12" → "Saved 12 links". One known of three: "Saved 2 links · 1 already in Teak, moved to the top". The network log shows `POST /v1/link-pastes` (202 `{ id }`), then `GET /v1/link-pastes/<id>` every few seconds until `status` isn't `running`. `/a`, `/b`, `/a`: "Save 2 links". During a save: "Still saving your last links. Try again in a moment." Make the `paste-links` pack's 195 cards by hand (no seed makes it) and paste its ten plus five new: "Saved … of … links · You've reached 200 cards" with "Upgrade".
- **Link inside a sentence.** `Read verify-<run-id> (https://example.com/?verify-<run-id>-s).`: "Open link" opens `https://example.com/?verify-<run-id>-s`; the card reads "Read verify-<run-id>.".
- **Characters.** `verify-<run-id> 3 < 5 & 7 > 2 <b>not bold</b>` reads exactly that.
- **Quote.** `"verify-<run-id> quote"`: "Quote: verify-<run-id> quote", dialog "Quote".
- **Blockquote.** `> verify-<run-id> a quote` (no type sent; the AI may make it a quote): once "Quote: …", tile and dialog read "verify-<run-id> a quote" without the `>`. `> a` then `> b` lose both markers.
- **Palette.** `#2050D0 #F4A261 verify-<run-id>`: "Text: …", then "Palette: …" within 30 s. One code beside words stays text unless the note says "palette".
- **Draft.** Type "verify-<run-id> draft", reload: kept (localStorage `teak:composer-draft:<user id>`; if unstorable, closing the tab asks). Save, reload: empty.
- **Esc.** Escape leaves the composer with text kept; "x" or "/" then runs its shortcut. An open slash or `[[` menu closes first.
- **Focus editor.** "Focus" (Control+e): full-screen "Markdown content"; Control+Enter saves; `verify-capx-9` and `long-term` count as one word. "/" then Escape closes only the menu (likewise Control+k's link editor); another Escape closes Focus to the card dialog, not "Focus".
- **New menu.** "New": "Note or link", "Upload files", "Record audio" with N, U, R (`exact: false`); "r" with nothing focused: "Recording audio"; `?` lists R under "Anywhere".
- **Phones and narrow windows.** 740 × 900: "u" opens the chooser (`filechooser`), "r" the recorder; Ctrl+K option "Upload files" (tap, not Enter). `devices['iPhone 13']`: header "Search", "View", "New", no key letters. `/?q=design`: no composer, first card under "N cards match".
- **Upload.** Drive the chooser over CDP ("Cloud sessions in detail", `apps/docs/content/docs/(open-source)/development.mdx`); `e2e` `upload` finds no input. "Uploading…", "File uploaded" ("Uploaded <n> files"), an "Image:" / "Video:" / "Audio:" / "Document:" card; `accept` has no `*/*`. Three good files, `x-empty.txt` and a `.exe`: "Uploaded 3 of 5 files. Empty file, nothing to save: x-empty.txt. Teak can't save this type of file: <name>.exe."; over three of a kind: "a, b, c, and 2 more".
- **File links.** Open an uploaded video and audio card and play it: the network log shows the file's `files.<host>/…/stored/file/…` link answer `Range: bytes=0-` with 206 and `Content-Range: bytes 0-<size-1>/<size>`. On that signed link: HEAD gives 200 with `Accept-Ranges`, `Content-Length` and `ETag`; `Range: bytes=10-19` → 206, 10 bytes; `bytes=-5` → the last 5; past the end → 416 `bytes */<size>` (production R2 only; Miniflare answers 206 with the whole file); `If-None-Match: <etag>` → 304, before and after a full GET fills the edge cache. An export's signed ZIP link answers the same. A browser reload doesn't send `If-None-Match` for media, so send it yourself (`packages/tests/src/journey/03-api.e2e.ts` has the local check).
- **Paste an image.** A `paste` `ClipboardEvent` with a `File`: "Uploading…", "File uploaded", an "Image:" card, composer empty; outside any field too.
- **Record audio.** Chromium with `--use-fake-ui-for-media-stream --use-fake-device-for-media-stream`: "Stop and Save" → "Audio recording saved", an "Audio:" card. "Discard" or Escape: nothing saved. A click outside keeps it open.

## Gotchas

- "Save" and "Focus" appear only with content; scope "Save" to the composer. Typing before it's ready can be lost.
- A leading `# `, `- `, `> ` or `/` always saves as text.
- Text with a URL becomes a link card that keeps its text; trailing punctuation isn't part of the link, brackets the URL opens (`…/wiki/Teak_(wood)`) are.
- A draft splits into links only when every non-empty line is one http(s) URL (plain, self-titled, or `<…>`), at least two.
- Paste jobs save 10 links, then ~30 a minute (100 take 3–4 minutes), one per account on the server; closing the tab drops only the toast.
- Processing shows only an aria-hidden bar; watch the card's name. The summary is in the dialog's "Summary". An emptied note shows "Empty note".
- Free plan: 200 cards ("Free card limit reached", "Upgrade" → `/settings/plan`); bursts: "Too many cards created. Please wait a moment." Delete what each run creates.
- Files share one queue (`card_create_submitted` {via: `file_upload`} per file); after a limit hit the rest aren't sent.
- Test video with WebM (VP9).
- Image tiles and the image dialog load resized copies from `files.<host>/__images/…`, which answer 200 to `If-None-Match`; only `…/stored/file/…` links answer Range and 304.
- Drops on the composer are refused ("Paste text or Markdown into this note."), as are files pasted into a card's note ("Paste plain text or Markdown.").
- A silent upload retries after a minute, twice, then "The upload stopped responding. Check your connection and try again." (hold the first `PUT` with `page.route`: "File uploaded" after ~62 s).
