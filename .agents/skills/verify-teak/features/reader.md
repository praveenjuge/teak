# Reader view

A link whose saved copy holds an article gets a **Preview · Read** toggle in the web card dialog. **Read** shows the article as Markdown: a header (site, byline, "N min read"), the title, the article, and a footer "Saved from {host} · {date} · Open original ↗". The workflow extracts it from the saved copy and rewrites the summary from it; search, the API, MCP, SDK and CLI read it.

## Sub-features

- `reader-toggle`: shown for links with an article; opens on Read for articles, news and research; `R` toggles.
- `reader-render`: tables, code, quotes and images render; scripts, frames and `javascript:` links are stripped.
- `reader-states`: preparing, failed to prepare, failed to load, and shortened.
- `reader-extract`: "extract article" stores Markdown and images, dropping page controls and wiki chrome.
- `reader-summary` rewrites `aiSummary` from an article of 200+ words.
- `reader-search` finds a link by a phrase only in its article.
- `reader-api`: `article` on cards and `GET /v1/cards/<id>/content?kind=article` in the API, CLI, MCP and SDK.

## How to get to it (user POV)

- Open a saved article's card; `R` or **Preview** switches. Search a phrase inside an article.

## Driving it with e2e MCP and the API

Preconditions: seed `reader-mix` ([README](./README.md), "Seeding a pack"); `reader-search-1000` is Convex-only. Without the link-fetch Container, save through `POST /v1/page-snapshots/upload` ([Saved copies of pages](./page-archive.md)).

Steps:

- **States.** In `#scenario-reader`: "The patient garden: a long read" opens on Read with images, a table that scrolls inside itself at 390 px, code and a quote; "Garden hose, 25 m" has no toggle; "An article still being prepared" shows "Preparing the article…"; "An article that couldn't be prepared" shows "Couldn't prepare this article." with **Try again**; "A page too long to keep whole" ends "Article shortened to fit."; the Arabic article reads right to left.
- **Toggle.** On a news card, `R` twice, `→` to the product card (no toggle), `←` back: Read. Scroll holds across `R`.
- **Links.** Article links open a new tab; **Open original ↗** on a card whose page is gone opens its copy via `/open/<cardId>`.
- **No page controls.** With the link fetcher, save `https://en.wikipedia.org/wiki/Bauhaus`: no "[edit]" in Read or `?kind=article`.
- **Live save.** A long article by snapshot shows "Preparing the article…", then the article without reload; `article.wordCount` appears.
- **Search.** `lantern137` and `"amber kestrel lantern" type:link` match article text only.
- **API.** `GET /v1/cards/<id>/content?kind=article` returns `kind: "article"` with `https://…/article-image/…` URLs; without `kind` an article card answers `404 NO_CONTENT`; `?kind=video` is `400 INVALID_INPUT`. `bun apps/cli/src/index.ts cards content <id> --kind article` prints it.
- **Wiki articles.** Older articles keep their Markdown until **Refresh details**. To test new extraction undeployed, run `extractArticle` locally on the saved copy (`pageArchive.storageKey`) with an `encodeImage` that returns its input, then serve it with `injectFaults(page, { rewriteQuery })` (`.agents/skills/verify-teak/scripts/app-api-faults.cjs`) pointing `articleUrl` and `articleImageUrls` at the files host with a new `textKey` and `imageKeys`, and `page.route` answering with `access-control-allow-origin: *`. "Tomato soup" shows "Food energy (per 100 g serving): 30 kcal (130 kJ)".

## Gotchas

- The article comes after the saved copy: allow a minute or more.
- `reader-search-1000` has no stored Markdown, so Read fails to load; it's for search.
- Without `kind`, the content API never returns an article.
