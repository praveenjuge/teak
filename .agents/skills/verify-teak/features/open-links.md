# Opening links

On the web, every way to open a link card's page goes one path. A link with an archived copy opens a new tab at `/open/<cardId>`, which checks the page: alive or unsure goes on to the original; gone (404, 410, dead domain) shows Teak's archived copy. A link without a copy opens directly. A page found gone gets an "Archived copy" chip in the card dialog.

## Sub-features

- `open-link-route`: `/open/<cardId>` for links with a copy; middle-click keeps the original URL.
- `open-check`: the check, cached 24 h alive and 6 h dead.
- `archive-view`: the archived-copy bar over a sandboxed copy.
- `archive-missing`: "Teak’s copy couldn’t be loaded."
- `open-unavailable`: "This card isn’t available."
- `dead-chip`: "Archived copy" chip in the dialog ("The original page was gone when last checked on <date>").

## How to get to it (user POV)

- "Open link" on a card, the dialog's title or image, or `/open/<cardId>`.

## Driving it with e2e MCP

Preconditions: seed `dead-links` ([README](./README.md), "Seeding a pack"); its links point at httpbin.org. On the E2E stack the fetcher only reaches a local server: start one that answers `/status/<code>` (e.g. `bun -e 'Bun.serve({port:4590,fetch:(r)=>new Response(null,{status:Number(new URL(r.url).pathname.split("/")[2])||200})})'`) and seed with `"origin":"http://1.1.1.1/teak-e2e-forward/4590"`. Search `#scenario-dead-links`.

- **Gone.** "Gone: 404" → "Open link": `/open/<id>` shows "Opening httpbin.org…", then the bar ("Saved Oct 19, 2026 from httpbin.org") and a frame with `sandbox` `allow-popups allow-popups-to-escape-sandbox` (no `allow-scripts`) reading "Scripts are blocked in this copy." Same for "Gone: 410", "Gone: the domain no longer exists" and "Gone, kept as text only" ("Text-only copy").
- **Cached.** Reopening within 6 hours skips "Opening…".
- **Over `/v1`.** The network log shows `POST /v1/cards/<id>/link-check` for the open, and the dialog chip reads `GET /v1/cards/<id>/link-check`; no `/app/card/linkCheck/...` call.
- **Alive or unsure.** "Alive: 200 …", "Refused: 403 …" and "Broken: 500 (opens the original)" go to the original with no `/open` history entry; "Slow: answers after 6 seconds …" offers "Open the original now" at 1.5 s and goes on at 4 s.
- **No copy.** "Gone, with no copy (opens the original)" opens httpbin directly.
- **Try the original.** Loads the real 404 in the tab; Back returns. "Open in Teak" opens the card's dialog.
- **Dialog chip.** "Gone: 404" shows the chip after "httpbin.org"; the title's `href` is unchanged.
- **Unavailable.** `/open/not-a-card` and the "Gone, in Trash" card: the wordmark, "This card isn’t available.", "Back to Teak", tab "Card not available · Teak".
- **390 px, dark, keyboard.** "No longer available" with buttons under "More actions"; the frame stays white in dark; Tab reaches the bar before the frame.
- **End to end.** `bun run --cwd packages/tests e2e src/web/dead-link.e2e.ts`: the archived copy, `/open` only for a link with a copy (the tile's "Open link" opens the original directly otherwise), an alive page going on to the original, and an unavailable card.

## Gotchas

- Only clicks check pages; past 30 checks a minute opens go straight to the original.
- Unsure answers (403, 429, 5xx, timeouts, TLS, redirect loops) open the original and aren't cached.
- A 200 "not found" page or a redirect home counts as alive.
- Only the web uses `/open`; signed out it goes through sign-in and back.
