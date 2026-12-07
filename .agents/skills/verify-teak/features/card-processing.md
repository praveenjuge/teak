# Card processing

After a save, Teak settles the card's type in the background, adds AI tags and a summary, and for links, files and media fetches previews, thumbnails, palettes and transcripts; each stage ends completed or failed in the card's processing status. A card edited mid-run is processed again; the older run never overwrites the newer.

## Sub-features

- `processing-stages` (**Save**, **Second view**): classify, categorize, metadata, renderables go pending → completed.
- `processing-on-screen` (**On screen**): while a card shows a stage pending or in progress, the web app reads it again every few seconds, and stops once it settles.
- `ai-language` (**Language**): tags and summary in the content's main language (English when none), stored as `cards.aiLanguage`.
- `ai-unreachable-link` (**Unreachable link**): no AI summary or tags unless a site summary, article or transcript gave text; an unpreviewed link is still described from its URL.
- `processing-run` (**Run**): one Workflow instance per revision, `card-<cardId>-<rev>`.
- `link-fetch-gave-up`: after "fetch link metadata" uses its 5 tries (renderer down, 5xx, 429, timeout), "save failed link preview" stores a failed preview, "categorize" and "generate metadata" still run, the run ends `complete`; a refresh keeps the stored preview ("keep link preview after refresh").
- `processing-files` (**Files**, **Deleted files**): objects under the account's key prefix; a preview image refused with 429 or 5xx retries in "store link preview image" for ~7½ minutes (into `linkPreview.imageStorageKey`), a 404 or non-image doesn't.
- `link-low-detail-screenshot` (**Low-detail screenshots**): under 32 KB for 1280×720 (`linkPreview.screenshotBytes`, `isLowDetailScreenshot` in `apps/core-worker/src/backend/reads/v1/screenshotDetail.ts`) the tile uses the text layout or the page's image, and the side panel leaves it out (`shownScreenshotUrl` in `apps/web/src/components/cards/linkCardImage.ts`); no size: kept. Screenshots keep the page's own body margin and padding (`SCREENSHOT_CLEANUP_CSS`), so `https://example.com/` renders centered.
- `processing-logs` (**Logs**, **Traces on the dev deployment**), `processing-crons` (**Crons**).

## How to get to it (user POV)

- Save a card anywhere; tags and summary appear within seconds.
- The run is internal: Local Explorer at `http://127.0.0.1:<coreWorker>/cdn-cgi/local/explorer`, its REST API at `/cdn-cgi/local/explorer/api` (root is the OpenAPI document).

## Driving it with the API and Local Explorer

Preconditions: a local stack (dev, or E2E via `bun run dev --stop` then `bun run --cwd packages/tests e2e:stack` until "E2E stack is up"; its AI is always fake). A key: `scripts/api-key.ts mint` ([api-cli-mcp](./api-cli-mcp.md)) or, on E2E, `createApiAccount("verify")` from `packages/tests/src/helpers/app.ts`. `X=http://127.0.0.1:<coreWorker>/cdn-cgi/local/explorer/api`, `API=<apiOrigin>` from `bun run dev --status --json`.

- **Save.** `curl -X POST $API/v1/cards -H "Authorization: Bearer $KEY" -H 'content-type: application/json' -d '{"content":"verify-<run-id> sourdough starter notes"}'`: `cardId`, `classify` and `metadata` `pending`.
- **Run.** `curl $X/workflows/teak-local-card-processing/instances/card-<cardId>-1`: `complete`; `result.steps` "load card", "classify", "generate metadata", "emit completion", "report complete" all `success: true`; output `{"mode":"completed", …, "metadata":{"aiTagsCount":4,"hasSummary":true, …}}`. Or `bunx wrangler workflows instances describe teak-local-card-processing latest --local --port <coreWorker>` in `apps/core-worker`.
- **Language.** Output has `"aiLanguage":"en","aiPromptVersion":3`; `sqlite3 "file:<vault file>?immutable=1" "SELECT ai_language FROM cards WHERE id = '<cardId>'"` (vault files in [backend](./backend.md)); the API doesn't return it.
- **On screen.** Save a link from the web composer and watch the network log: `GET /v1/cards/library` repeats every ~2.5 s until the tile has its preview, then stops (no reload). `src/web/data-layer.e2e.ts` checks it with a card marked as processing.
- **Second view.** `curl $API/v1/cards/<cardId> -H "Authorization: Bearer $KEY"`: `aiTags`, `aiSummary`, every stage `completed`.
- **Unreachable link.** Save `https://example.com/verify-<run-id>-missing`: `linkPreview.status` `"error"`, no `aiSummary`, empty `aiTags`, metadata `completed`, output `"aiTagsCount":0,"hasSummary":false`; "Archived copy" says "The page couldn't be reached". Also `bun test apps/core-worker/src/workflows/cardProcessing/metadata.test.ts`.
- **Logs.** `curl -X POST $X/local/observability/query -H 'content-type: application/json' -d '{"sql":"SELECT level, message FROM logs WHERE level IN (?, ?) ORDER BY ts_ms DESC LIMIT 20","params":["error","warn"]}'`; root spans: `SELECT service, name, outcome, duration_ms FROM spans WHERE parent_id IS NULL ORDER BY start_ms DESC`.
- **Files.** `curl "$X/r2/buckets/teak-local-files/objects"`: keys `users/<user key>/cards/…`.
- **Deleted files.** A URL signed with `buildFileSigningPayload` and `E2E_FILES_SIGNING_SECRET` (`scripts/dev/local-stack/coreWorker.ts`) answers 200 twice with one `ETag`; after deleting the card, or `bunx wrangler r2 object delete teak-local-files/<key> --local --persist-to .agents/.state/core-worker/<dev|e2e>/state --config .agents/.state/core-worker/<dev|e2e>/wrangler.json` in `apps/core-worker`: 404. A replaced object answers its new `ETag`.
- **Crons.** `curl "$X/local/workers"` lists crons; `curl -X POST "$X/local/scheduled?worker=teak-core-local" -H 'content-type: application/json' -d '{"cron":"*/15 * * * *","scheduled_time":1796616000000}'` (a Monday 04:00 UTC): `"outcome":"ok"` and `[cron] pending uploads swept` in the Worker log (the weekly pending-upload sweep runs from the 15-minute trigger at that tick). Cleanups, the AI backfill and the orphan sweep are the backend's 15-minute sweeps: [backend](./backend.md) **Crons**.
- **Regression proof.** `bun test apps/core-worker/src/workflows/cardProcessing/engine.test.ts`.
- **Low-detail screenshots.** `https://blank.org/?teak-verify=<run-id>` and `http://info.cern.ch/?teak-verify=<run-id>` (~6 KB, ~28 KB): text layout and no screenshot in the side panel; seeded links (50–360 KB) keep screenshots. Sizes from `searchCardsPaginated` (`injectFaults(page, { observe })`, `metadata.linkPreview.screenshotBytes`).

## Gotchas

- `ai-language` needs real Workers AI (`bunx wrangler login`); save ja, es, de, ko, zh and fr notes by hand (90% is the bar), plus a Japanese-signage photo, a textless photo, a German PDF and a Spanish voice note.
- Old links keep URL-written summaries; prove `ai-unreachable-link` on a new link.
- Empty text or quote cards skip the AI.
- Fake AI (`apps/core-worker/e2e/fakeAi.ts`): tags are the first words, summaries start "Saved note about"; text cards log `malformed_clef_response` (`decide-card-type`).
- At capacity Workers AI answers `AI_CAPACITY` (429) and the step retries, unreported to PostHog: `bun test apps/core-worker/src/opContract.test.ts`.
- Another form of a link's own URL stays a link, even `.pdf` (`packages/shared/utils/bareLink.ts`): try `https://www.example.com/report.pdf?utm_source=x`.
- The E2E stack lacks Browser Run, Vectorize and Containers; the dev stack has the first two after `bunx wrangler login`, Containers only on x86-64 Docker or `TEAK_DEV_CONTAINERS=1`.
- "Refresh details" skips `LINK_PAGE_CACHE`: `bun test apps/core-worker/src/workflows/cardProcessing/linkMetadata.test.ts`.
- An edit starts `card-<cardId>-2`; the old run is `terminated` or ends `{"mode":"skipped","reason":"superseded"}`. `errored` is a real failure (`result.error`).
- Explorer state is in `.agents/.state/core-worker/<dev|e2e>/state` (E2E wiped on restart). Never `DELETE` or `PATCH …/status` a run used as evidence.
