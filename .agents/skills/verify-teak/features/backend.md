# Backend and background work

The Core Worker behind every surface: health, sessions, card processing, crons and backups, Save by email, and self-hosting it. Features: [Backend](#backend), [Card processing](#card-processing), [Save by email](#save-by-email), [Self-hosting](#self-hosting).

## Sub-features

### Backend

The Core Worker's backend (`apps/core-worker/src/backend`) serves every account, on Teak and on the local stack: D1 `teak-global`, per-user UserVault Durable Objects, and the Core Worker's ops over its `CORE` self-binding. It answers at `/api` on the API host (`teakvault.com/api` in production).

- `backend-healthz`: `/v1/healthz` checks D1, a probe vault (`__healthz__`) and Core.
- `backend-public-healthz`: public `GET /healthz`, also through the edge.
- `backend-session`: `/app/session` names an AuthKit token's user.
- `backend-local`: the checkout's Core Worker in workerd, at `urls.apiOrigin` (its `/api`).
- `backend-web`: the web reads and writes cards (the grid, search, the dialog, pins, Trash, bulk actions and saving) through `/v1` with its session, file uploads (`POST /v1/uploads` then `POST /v1/cards` with `fileFacts`) included; it makes no app API call, so a stack log of a web session has no `/api/app/` line.
- `backend-writes`: every app API mutation, action and `/v1` write.
- `backend-keys`: `/v1` keys checked by SHA-256 in D1 `api_keys`.
- `backend-deletion`: Delete account empties the vault and removes the WorkOS user, objects, vectors and PostHog person.
- `backend-background`: Workflows process saves through the vault's gateway, then embed.
- `backend-new-accounts`: D1 row, onboarding cards, working search.
- `backend-mcp`: `/mcp`, OAuth discovery, `POST /v1/oauth/disconnect`.
- `backend-edge-limits`: the edge proxy checks a key's or WorkOS token's owner with the backend's `authorizeV1` (read-only, D1), charges that owner's limit (120 a minute, then 429 `RATE_LIMITED`) or, for a refused credential, the address's (60 a minute), and hands both to the backend in-process (`EdgeHandoff`), so `/v1` doesn't check the credential twice. The backend still charges each key or Connect request to the caller's exact vault bucket (120 a minute), since the edge bindings count per location; past it REST answers 429 `RATE_LIMITED` and a lone MCP message a JSON-RPC 429 (`-31429`), each with `Retry-After`. A revoked key is refused on its next request.
- `backend-crons`: 15-minute sweeps via the `teak-api-sweeps` queue (its name kept) into D1 `sweep_runs`.
- `backend-backups`: nightly backups to R2 `teak-vault-backups`, with operator restore routes.
- `backend-polar`: Polar webhooks at `POST /polar/events`; forged 403, no `POLAR_WEBHOOK_SECRET` 404.
- `backend-deployed`: the same healthz at `https://teakvault.com/api`.

### Card processing

After a save, Teak settles the card's type in the background, adds AI tags and a summary, and for links, files and media fetches previews, thumbnails, palettes and transcripts; each stage ends completed or failed in the card's processing status. A card edited mid-run is processed again; the older run never overwrites the newer.

- `processing-stages` (**Save**, **Second view**): classify, categorize, metadata, renderables go pending → completed.
- `processing-on-screen` (**On screen**): while a card shows a stage pending or in progress, the web app reads it again every few seconds, and stops once it settles.
- `ai-language` (**Language**): tags and summary in the content's main language (English when none), stored as `cards.aiLanguage`.
- `ai-unreachable-link` (**Unreachable link**): no AI summary or tags unless a site summary, article or transcript gave text; an unpreviewed link is still described from its URL.
- `processing-run` (**Run**): one Workflow instance per revision, `card-<cardId>-<rev>`.
- `link-fetch-gave-up`: after "fetch link metadata" uses its 5 tries (renderer down, 5xx, 429, timeout), "save failed link preview" stores a failed preview, "categorize" and "generate metadata" still run, the run ends `complete`; a refresh keeps the stored preview ("keep link preview after refresh").
- `processing-files` (**Files**, **Deleted files**): objects under the account's key prefix; a preview image refused with 429 or 5xx retries in "store link preview image" for ~7½ minutes (into `linkPreview.imageStorageKey`), a 404 or non-image doesn't.
- `link-low-detail-screenshot` (**Low-detail screenshots**): under 32 KB for 1280×720 (`linkPreview.screenshotBytes`, `isLowDetailScreenshot` in `apps/core-worker/src/backend/reads/v1/screenshotDetail.ts`) the tile uses the text layout or the page's image, and the side panel leaves it out (`shownScreenshotUrl` in `apps/web/src/components/cards/linkCardImage.ts`); no size: kept. Screenshots keep the page's own body margin and padding (`SCREENSHOT_CLEANUP_CSS`), so `https://example.com/` renders centered.
- `processing-logs` (**Logs**, **Traces on the dev deployment**), `processing-crons` (**Crons**).

### Save by email

A user turns on Save by email in Settings and sends or forwards anything to `save@in.teakvault.com` from their sign-in email. A short one-link email becomes a link card; anything else becomes a note headed with the subject; attachments become their own cards. All are tagged `email`. Refused mail is rejected at delivery; mail past 60 an hour or at the free 200-card limit is dropped without a reply.

- `email-settings`: switch, address, sender, last email.
- `email-note`: a clean note from a newsletter.
- `email-link`: a one-link email as a link card.
- `email-attachments`: each attachment a card.
- `email-refused`: refusals and once-only redelivery.

### Self-hosting

A self-hoster deploys their own Core Worker, backend included, from `apps/core-worker/self-host/wrangler.jsonc` with `bun run deploy:self-host`, taking values from the ignored `self-host/.env`. The first deploy creates the R2 bucket and KV namespaces; later deploys keep them. Nothing reports to Teak's PostHog.

- `self-host-plan` checks `self-host/.env` and turns it into `--var`, `--domain` and `--route` flags.
- `self-host-secrets` uploads `self-host/.env.secrets` only with `--with-secrets`.
- `self-host-copy` deploys the ignored `self-host/wrangler.deploy.jsonc`, leaving the committed config untouched.
- `self-host-boot` serves `/__health` and a signed `capabilities` answer.
- `self-host-ai-gateway` routes Workers AI through `default`, or `AI_GATEWAY_ID`, with logging off.
- `self-host-billing-off`: `BILLING_DISABLED=true` (Core Worker vars) gives everyone Pro and hides Plan.
- `self-host-telemetry`: silent without the self-hoster's own PostHog token and `TEAK_ANALYTICS_ENABLED=true`.

## How to get to it (user POV)

### Backend

- Local: `urls.apiOrigin`, which is `http://localhost:<coreWorker port>/api` (`bun run --cwd packages/tests e2e:stack` for the E2E stack).
- Deployed: `https://teakvault.com/api`, the Core Worker Workers Builds deploys on pushes to `main`.

### Card processing

- Save a card anywhere; tags and summary appear within seconds.
- The run is internal: Local Explorer at `http://127.0.0.1:<coreWorker>/cdn-cgi/local/explorer`, its REST API at `/cdn-cgi/local/explorer/api` (root is the OpenAPI document).

### Save by email

- Settings → Integrations (`/settings/integrations`) → "Save by email"; search `#email`.

### Self-hosting

- `/docs/self-hosting#core-worker`: in `apps/core-worker`, copy `self-host/example.env` to `self-host/.env`, then `bun run deploy:self-host -- --with-secrets` (first) or `bun run deploy:self-host`.
- `/docs/self-hosting#billing-optional`: `BILLING_DISABLED=true` on the Core Worker.
- `/docs/self-hosting#telemetry-optional`: `VITE_PUBLIC_POSTHOG_PROJECT_TOKEN`, `TEAK_ANALYTICS_ENABLED`.

## Driving it with e2e MCP, the e2e runner, curl and the CLI

### Backend

**Proved by** `bunx e2e run src/journey/18-teak-api.e2e.ts src/journey/19-api-edge.e2e.ts` from `packages/tests` (Health, Session, Edge limits).

*Driving it with curl and scripts/api-key.ts.*

```bash
E=.agents/.state/verify/<run-id> && mkdir -p "$E"
API="$(jq -r .urls.apiOrigin .agents/.state/stack.json)"
bun .agents/skills/verify-teak/scripts/api-key.ts session   # a 15-minute AuthKit session token for the stack's account
TOKEN="$(jq -r .accessToken .agents/.state/verify/session.json)"
redact() { sed -E 's/"(workosUserId|sessionId)":"[^"]+"/"\1":"<redacted>"/g'; }
```

Local D1: `.agents/.state/core-worker/<dev|e2e>/state/v3/d1/miniflare-D1DatabaseObject/<hash>.sqlite`; vaults: `…/state/v3/do/teak-core-local-UserVault/` (owner in `__miniflare_do_name`). Read with `sqlite3 "file:<path>?immutable=1" "<sql>"`; it may miss the newest writes.

Steps:

- **Public health.** `curl -si "$API/healthz" | tee "$E/backend-public-healthz.txt"`: 200 `{"status":"ok","service":"teak-api","version":"v1"}` (the service name stays for clients that check it).
- **Routes.** `curl -sS "$API/openapi.json" | jq -c '.paths|keys'` lists the `/v1` routes; `.servers` never names the internal origin. `$API/v1/nope`: 404 `NOT_FOUND`.
- **Web app and keys.** In the web app make a folder, rename a tag and mint a key: `grep -E "POST /app/[^ ]+ [0-9]{3}" .agents/.state/stack.log | tail` shows each 200; `curl -sS -H "Authorization: Bearer <the new key>" "$API/v1/folders"` lists the folder; revoked, it answers 401 `INVALID_API_KEY`.
- **Deployed.** **Health** and the 401 **Session** cases on `https://teakvault.com/api`.
- **New accounts and background work.** On the E2E stack, from `packages/tests`: `E2E_TELEMETRY_DISABLED=1 bunx e2e run src/journey/01-signup.e2e.ts src/journey/15-background-work.e2e.ts src/journey/16-email-in.e2e.ts` passes. `SELECT count(*) FROM users` in `teak-global` counts the new account; each vault (`sqlite3 "file:.agents/.state/core-worker/e2e/state/v3/do/teak-core-local-UserVault/<file>.sqlite?immutable=1" "SELECT kind,state,count(*) FROM workflow_dispatches GROUP BY 1,2; SELECT count(*), sum(hash IS NOT NULL) FROM card_embeddings;"`) shows every run `done` (an edit's older run `superseded`) and every embedding hashed.
- **Deletion.** Delete account: the key stops at once, the WorkOS user goes, the vault empties, the owner row keeps only ID and deletion date.
- **Backups.** `ADMIN="Authorization: Bearer teak-local-admin-token-0001"`, `U=<teakUserId>` (from `/v1/me`). `curl -sS -X POST "$API/internal/accounts/$U/backups" -H "$ADMIN"`: 201 with `key` and `rows`. Change a card's title via `/v1/cards/<id>`, then `curl -sS -X POST "$API/internal/accounts/$U/backups/restore" -H "$ADMIN" -H 'Content-Type: application/json' -d "{\"key\":\"<key>\"}"`: 200 (`embeddings.reembed` equal to the embedded cards) and the old title is back. `"key":"vaults/teak_other/x.ndjson.gz"` answers 409 `REFUSED`; `curl -sS "$API/internal/accounts/$U/bookmark?at=2020-01-01T00:00:00Z" -H "$ADMIN"` 400. `GET …/backups` lists it. Local PITR answers an all-zero bookmark.
- **Crons.** `curl -sS -X POST "http://localhost:<coreWorker port>/cdn-cgi/local/explorer/api/local/scheduled?worker=teak-core-local" -H 'content-type: application/json' -d '{"cron":"*/15 * * * *"}'`; at a quarter-hour with tasks, `sqlite3 "file:<the local D1 file>?immutable=1" "SELECT * FROM sweep_runs ORDER BY started_at DESC LIMIT 1"` shows `done` equal to `enqueued`.

### Card processing

**Proved by** `bunx e2e run src/journey/15-background-work.e2e.ts` from `packages/tests` (Save, Run, Second view).

*Driving it with the API and Local Explorer.*

Preconditions: a local stack (dev, or E2E via `bun run dev --stop` then `bun run --cwd packages/tests e2e:stack` until "E2E stack is up"; its AI is always fake). A key: `scripts/api-key.ts mint` ([api-cli-mcp](./api-cli-mcp.md#api-cli-and-mcp)) or, on E2E, `createApiAccount("verify")` from `packages/tests/src/helpers/app.ts`. `X=http://127.0.0.1:<coreWorker>/cdn-cgi/local/explorer/api`, `API=<apiOrigin>` from `bun run dev --status --json`.

- **Language.** Output has `"aiLanguage":"en","aiPromptVersion":3`; `sqlite3 "file:<vault file>?immutable=1" "SELECT ai_language FROM cards WHERE id = '<cardId>'"` (vault files in [backend](./backend.md#backend)); the API doesn't return it.
- **On screen.** Save a link from the web composer and watch the network log: `GET /v1/cards/library` repeats every ~2.5 s until the tile has its preview, then stops (no reload). `src/web/data-layer.e2e.ts` checks it with a card marked as processing.
- **Unreachable link.** Save `https://example.com/verify-<run-id>-missing`: `linkPreview.status` `"error"`, no `aiSummary`, empty `aiTags`, metadata `completed`, output `"aiTagsCount":0,"hasSummary":false`; "Archived copy" says "The page couldn't be reached". Also `bun test apps/core-worker/src/workflows/cardProcessing/metadata.test.ts`.
- **Logs.** `curl -X POST $X/local/observability/query -H 'content-type: application/json' -d '{"sql":"SELECT level, message FROM logs WHERE level IN (?, ?) ORDER BY ts_ms DESC LIMIT 20","params":["error","warn"]}'`; root spans: `SELECT service, name, outcome, duration_ms FROM spans WHERE parent_id IS NULL ORDER BY start_ms DESC`.
- **Files.** `curl "$X/r2/buckets/teak-local-files/objects"`: keys `users/<user key>/cards/…`.
- **Deleted files.** A URL signed with `buildFileSigningPayload` and `E2E_FILES_SIGNING_SECRET` (`scripts/dev/local-stack/coreWorker.ts`) answers 200 twice with one `ETag`; after deleting the card, or `bunx wrangler r2 object delete teak-local-files/<key> --local --persist-to .agents/.state/core-worker/<dev|e2e>/state --config .agents/.state/core-worker/<dev|e2e>/wrangler.json` in `apps/core-worker`: 404. A replaced object answers its new `ETag`.
- **Crons.** `curl "$X/local/workers"` lists crons; `curl -X POST "$X/local/scheduled?worker=teak-core-local" -H 'content-type: application/json' -d '{"cron":"*/15 * * * *","scheduled_time":1796616000000}'` (a Monday 04:00 UTC): `"outcome":"ok"` and `[cron] pending uploads swept` in the Worker log (the weekly pending-upload sweep runs from the 15-minute trigger at that tick). Cleanups, the AI backfill and the orphan sweep are the backend's 15-minute sweeps: [backend](./backend.md#backend) **Crons**.
- **Regression proof.** `bun test apps/core-worker/src/workflows/cardProcessing/engine.test.ts`.
- **Low-detail screenshots.** `https://blank.org/?teak-verify=<run-id>` and `http://info.cern.ch/?teak-verify=<run-id>` (~6 KB, ~28 KB): text layout and no screenshot in the side panel; seeded links (50–360 KB) keep screenshots. Sizes from `searchCardsPaginated` (`injectFaults(page, { observe })`, `metadata.linkPreview.screenshotBytes`).

### Save by email

**Proved by** `bunx e2e run src/journey/16-email-in.e2e.ts` from `packages/tests` (Settings, Note, Attachments).

Preconditions: no seed makes the `email-in` and `email-attachments` packs ([README](./README.md), "Seeding a pack"): mail what a step needs through the Core Worker's email handler (`POST <coreWorker origin>/cdn-cgi/local/email`), as `packages/tests/src/journey/16-email-in.e2e.ts` does, or report it unreachable.

- **Link.** `example.com/essays/slow-reading` has the note "Worth a read:".

### Self-hosting

*Driving it with Bash and Wrangler.*

Preconditions: from `apps/core-worker`, a throwaway `.env` with every key `self-host/example.env` marks required, `example.com` values and `FILES_BASE=https://files.example.com`, and a `.env.secrets` with each secret in `secrets.required` of `self-host/wrangler.jsonc` as `test`; delete them and `self-host/wrangler.deploy.jsonc` after. **(account)** steps need Workers Paid, `CLOUDFLARE_API_TOKEN` and Docker; report them not reached in cloud sessions.

Steps:

- **Missing `.env`.** `bun run deploy:self-host` exits 1 with "Missing apps/core-worker/self-host/.env. Copy self-host/example.env…".
- **Plan and flags.** `bun run deploy:self-host -- --dry-run --outdir <tmp> --containers-rollout=none` prints `wrangler deploy --config self-host/wrangler.deploy.jsonc --var …` with one `--var` per `.env` key and `--domain files.example.com`, and lists the bindings, including `BUCKET (teak-files)` and `AI_GATEWAY_ID ("default")`. `API_PUBLIC_HOST=example.com` plus `WORKOS_AUTHKIT_DOMAIN=https://example.authkit.app` adds four `--route` flags; `TYPO=1` exits 1 with "Unknown keys in self-host/.env: TYPO"; `AI_GATEWAY_ID=my-gateway` gives `--var AI_GATEWAY_ID:my-gateway`.
- **Secrets.** Without `--with-secrets`: "Not uploading self-host/.env.secrets; pass --with-secrets to upload it." With it: `--secrets-file self-host/.env.secrets`; with no file, exit 1 "--with-secrets needs…".
- **Committed config untouched.** `git status --short --ignored self-host` shows `.env`, `.env.secrets`, `wrangler.deploy.jsonc` as `!!`; `git diff self-host/wrangler.jsonc` is empty.
- **Boot.** `bunx wrangler dev --config self-host/wrangler.jsonc --local --port 8799 --enable-containers=false --var FILES_BASE:http://localhost:8799 --var API_PUBLIC_HOST:localhost`, plus `--var <NAME>:test` for each required secret and `--var` for each other required `.env` key. `curl localhost:8799/__health`: `{"ok":true}`. `bunx wrangler d1 migrations apply GLOBAL_DB --local --config self-host/wrangler.jsonc` first, then `curl localhost:8799/api/v1/healthz`: 200 with `global`, `vault` and `core` ok. Stop with `pkill -f "wrangler dev --config self-host"`.
- **Web telemetry, build.** In `apps/web`, `env -u POSTHOG_CLI_API_KEY VITE_PUBLIC_POSTHOG_PROJECT_TOKEN=phc_selfhosted_example TEAK_ANALYTICS_ENABLED=true bunx vite build`: `grep -rl phc_selfhosted_example dist/client` and `dist/server/index.js` match; without `TEAK_ANALYTICS_ENABLED` nothing in `dist` matches.
- **Web telemetry, runtime.** `resolvePostHogToken({ analyticsEnabled: "true", token: "phc_selfhosted_example" })` (`src/lib/analyticsGate.ts`) returns the token; `undefined`, `"false"` or `"1"` return `undefined`.
- **Own project for deletions.** `bun test packages/shared/__tests__/posthog.test.ts`: `posthogProjectId("12345")` is `12345`, unset is `660923`; `deleteAnalyticsPerson` (`apps/core-worker/src/backend/background/purges.ts`) posts to `/api/projects/<that id>/persons/bulk_delete/`. `bun test scripts/repo/teak-posthog-token.test.ts` passes (Teak's token only in the production config, its types and `.agents/guides/analytics.md`).
- **Billing off (local stack).** First `/settings` lists "Plan" and "<n> of 200 cards", and `GET <apiOrigin>/v1/me` has `plan` `"free"`, `cardLimit` 200. Add `"BILLING_DISABLED": "true"` to `vars` in `.agents/.state/core-worker/dev/wrangler.json`: no "Plan" in nav or palette, badge "Pro", "<n> cards saved, with no limit.", `/settings/plan` lands on `/settings`, `/v1/me` has `plan` `"pro"`, `cardLimit` `null`. Remove the var after.
- **(account) First deploy.** After creating the guide's queues and Vectorize index, `bun run deploy:self-host -- --with-secrets` provisions the bucket and KV; a second deploy provisions nothing.
- **(account) Gateway.** Save a link on a deployment using this Worker: AI Gateway `default` lists requests for its tags and summary, with no prompt or reply body.

## Gotchas

### Backend

- The dev stack keeps D1 and vaults in `.agents/.state/core-worker/dev`; the E2E stack starts empty.
- `core` calls the Worker's own `/__health` over the `CORE` self-binding; a `core` 503 is in `.agents/.state/stack.log`.
- Tokens from another WorkOS environment answer 401.
- `/internal` takes the local admin token only on local stacks; deployed it answers 404 outside an owner's restore.
- A local restore's re-embeds fail without a Workers AI login; the restore still completes.

### Card processing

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

### Save by email

- Only the sign-in email is accepted (case-insensitive), not aliases or forwarders.
- Over the limits, mail is dropped silently.
- Email Routing takes up to 25 MiB, about 18 MB of attachments.
- The address comes from `inboundEmailDomain` in `packages/shared/files/inboundEmail.ts` (`in.teakvault.com` when unset).
- An unnamed attachment of a known type becomes `attachment-<n>.<extension>` (`packages/shared/fileFormats.ts`); `bun test apps/core-worker/src/email/attachments.test.ts`.

### Self-hosting

- Without `--with-secrets` the first deploy fails: a Worker that doesn't exist can't take `wrangler secret put`.
- A gateway other than `default` must exist before the deploy.
