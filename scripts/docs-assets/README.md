# Docs images

One pipeline makes every docs image and the home page's feature showcase. A
docs image is a 1600 × 1000 WebP: the meadow wallpaper with a window on it,
holding a real web app capture or an HTML mock. Showcase images are bare
captures.

| Kind | What it shows | Made by |
| --- | --- | --- |
| `web`, `window` | The whole web app window | `capture.ts` |
| `web`, `focus` | One part of it, such as an open card or a menu, with numbered markers when the page explains them | `capture.ts` |
| `web`, `raw` | A bare capture for `apps/docs/public/home-showcase` | `capture.ts` |
| `mock` | A terminal, chat, editor, browser, email or diagram | `mocks.ts` |

## Files

- `shots.ts`: every image, its alt text (as the page uses it), and
  `PAGES_WITHOUT_IMAGES`.
- `seed.ts`, `seed-names.ts`: the cards the Features shots add, and the names
  `capture.ts` opens them by.
- `capture.ts`: signs in to the local stack and captures web shots into
  `.cache/`.
- `mocks.ts`: HTML for every mock and diagram. `render.ts`: frames and writes
  WebP.
- `shots.test.ts`: fails when a page lacks an image, an image is missing or
  stale, or alt text drifts from `shots.ts`.

## Refresh the images

1. **Stack.** `bun run dev --detach`. Captures sign in as the stack's account
   and show a made-up person (`alex@example.com`).
2. **Library.** `bun run build:cli`, mint a key
   (`bun .agents/skills/verify-teak/scripts/api-key.ts mint`), set
   `TEAK_API_KEY` and `TEAK_API_URL`, then run
   `bun scripts/store-assets/seed.ts --apply` and `bun scripts/docs-assets/seed.ts`
   (a folder, linked notes, a table, a highlighted Wikipedia article). Wait a
   minute for previews and AI tags.
3. **Connected app.** For the Security shots, run `teak login --no-browser`
   once against the same backend.
4. **Capture.** `bun scripts/docs-assets/capture.ts [name …]`.
5. **Render.** `bun scripts/docs-assets/render.ts [name …]`. Mocks need no
   stack; the WebMCP mock reuses the `library` capture.
6. **Check.** `bun test scripts/docs-assets`, then look at every image before
   committing.

Both scripts use `CHROME_PATH` if set, else Playwright's Chromium. Mocks use
Allo (`apps/docs/public/fonts`) and JetBrains Mono.

## Add an image

Add a shot to `shots.ts`, its steps to `PREPARE` in `capture.ts` (for a web
shot) or its HTML to `mocks.ts`, render it, and put it on the page with the
shot's alt text: `![<alt>](./images/<name>.webp)`, or `../images/` from a page
in a group folder.

Blog posts (`apps/docs/content/blog`) use the same pipeline: a blog shot sets
`out: BLOG_IMAGES` and a pastel gradient `backdrop`. Each post opens with a
cover named after its file and can show a docs image with
`../docs/images/<name>.webp`.
