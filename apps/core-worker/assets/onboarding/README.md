# Getting-started files

New accounts get one card of each type (`ONBOARDING_CARDS` in `packages/convex/shared/onboarding/cards.ts`). teak-api (`apps/api-worker/src/background/onboarding.ts`) asks this Worker to store every file below in the new account at once (the `store-onboarding-files` op, `apps/core-worker/src/storage/onboardingFiles.ts`), then writes all the cards already processed, so sign-up runs no AI or rendering work and the grid never reflows.

The files ship as Worker [static assets](https://developers.cloudflare.com/workers/static-assets/) (`assets` in `apps/core-worker/wrangler.jsonc`, read through `env.ASSETS`), never served at a public path. `.assetsignore` keeps this README and the cheat sheet's HTML out of the upload. Every file a card names must exist here (`packages/convex/__tests__/card/defaultCards.test.ts`).

## Originals

| File | Made from |
| --- | --- |
| `coral-lily.webp` | [Photo by Jesse Bauer](https://unsplash.com/photos/macro-photography-of-orange-flower-kTiJ4R3WVdw) on Unsplash (Unsplash License), 2400×1600 |
| `brand-refresh-voice-memo.m4a` | Text to speech (Piper, `en_US-lessac-high` voice), AAC mono 96 kbps |
| `teak-search-cheat-sheet.pdf` | `teak-search-cheat-sheet.html`, printed to A4 in Chromium |
| `find-anything-in-teak.mp4` | A 2× screen recording of the web app, H.264 at 1920×1200 (`-preset veryslow -tune stillimage -crf 24 -g 60`, with keyframes forced at the ten scrub times) |

The voice memo's transcript must keep the word "serif", which its card's note asks people to search for.

## Processed output

The cards carry what Teak's pipeline made of the originals (`packages/convex/shared/onboarding/processed.ts`: dimensions, duration, waveform, transcript, colors, AI summaries and tags) and these derivatives:

| File | Card field |
| --- | --- |
| `cheat-sheet-thumbnail.png` | The PDF's `thumbnailKey` (its first page) |
| `tour-thumbnail.jpg` | The video's `thumbnailKey` (a clean frame at 0.7 s) |
| `tour-scrub.jpg` | The video's `scrubKey` (10 frames of 360×224), built with the Files renderer's own `tileCommand` and `spriteCommand` |
| `apps-image.webp` | The link's `linkPreview.imageStorageKey` (teakvault.com's Open Graph image) |
| `apps-screenshot.jpg` | The link's `linkPreview.screenshotStorageKey` (teakvault.com/apps at 2×) |

To recapture after changing an original: save the original as a card on a local stack, wait for processing, read the card through the API, and download each derivative. Copy the facts into `ONBOARDING_CARDS` and `processed.ts`; summaries and tags may be tightened by hand.

Keep the set small: every new account stores its own copy in R2 (about 3.6 MB), and each file must stay under the 25 MiB static asset limit.
