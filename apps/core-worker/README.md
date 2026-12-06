# @teak/core-worker

The Cloudflare Worker for file delivery, uploads, card processing, imports,
exports, Save by email, background work and the API/MCP edge proxy. How it
fits with teak-api, Convex and the apps: `apps/docs/content/docs/(open-source)/architecture.mdx`.
Self-hosting it: `apps/docs/content/docs/(open-source)/self-hosting.mdx`,
"Core Worker". This file covers operating Teak's own Workers.

| Worker | Config | Notes |
| --- | --- | --- |
| `core-worker` (production) | `wrangler.jsonc` | Serves `files.teakvault.com` from `teak-files-prod`. Container apps keep their `teak-files-proxy-*` names; renaming would create new apps. |
| `core-worker-dev` (development) | `development/wrangler.jsonc` | workers.dev only; container apps `teak-files-dev-*`. See "Development Worker and storage isolation". |
| self-hosted | `self-host/wrangler.jsonc` | `bun run deploy:self-host` deploys an ignored copy, `self-host/wrangler.deploy.jsonc`, because Wrangler writes resource IDs back into the config it deployed. |

`src/deployment.test.ts` keeps the self-host config equal to `wrangler.jsonc`
apart from account, routes and resource IDs: a binding, queue, cron or limit
added to production goes there in the same change.

**Backends.** Production talks to teak-api over service bindings
(`TEAK_API_EDGE`, `TEAK_API_GATEWAY`, `TEAK_API_INBOUND`); teak-api calls in
over `CORE` (signed ops) and `CORE_BACKGROUND` (`src/teakApiBackground.ts`).
Development and self-hosted Workers bind none of these and talk to Convex
(`API_UPSTREAM_ORIGIN`, `CONVEX_SITE_URLS`); production still lists its
Convex deployment in `CONVEX_SITE_URLS` for crons.

**Gotchas.**

- File links are HMAC-signed (`buildSignedWorkerFileUrl`) and cached with
  `FILES_PRIVATE_CACHE_CONTROL` (a day less than a link lasts). An edge-cache
  hit first `head`s the object, so deleted objects 404. The bucket is never
  public. `/__health` is an unauthenticated liveness probe.
- AI Gateway (`AI_GATEWAY_ID`, `src/ai/aiGateway.ts`) calls set
  `collectLog: false` (prompts hold card content) and `skipCache: true`.
  Whisper bypasses the gateway (no streamed bodies). A named gateway must
  exist before a deploy that names it.
- The Worker needs Workers Paid: `cpu_ms` 5 minutes and `subrequests` 20,000
  let a 10,000-file export run in one request.

## Source layout

`src/index.ts` is the entry; the root of `src/` holds only shared plumbing
(`ops.ts`, `lib.ts`, `telemetry.ts`, `convexRpc.ts`, `opFailure.ts`,
`deletionGate.ts`, `teakApiBackground.ts`). Everything else sits in its
area's folder (`edge/`, `ai/`, `images/`, `media/`, `archives/`, `storage/`,
`scheduled/`, `workflows/`, `queues/`, `email/`), with tests beside each
module and shared doubles in `test/` and `fixtures/`.

## Public API and MCP proxy

`src/edge/apiProxy.ts` is the only way `teakvault.com/api`, `/mcp` and the
OAuth discovery documents reach the backend (architecture.mdx, "Public API
and MCP"). Zone routes in `wrangler.jsonc` catch them ahead of `teak-site`;
without them these paths 404. With `TEAK_API_EDGE` bound requests go to
teak-api, otherwise to `API_UPSTREAM_ORIGIN` (`/api` → `/v1`). No
`API_PUBLIC_HOST` means no proxying (development sets none).

Bodies over `API_PROXY_MAX_BODY_BYTES` (20,000,000) get 413.
`src/edge/apiProxy.test.ts` checks every proxied path's upstream URL.

**WAF.** `waf/rules.ts` holds the zone's one custom rule: `/api` and `/mcp`
requests whose `Content-Length` exceeds `API_PROXY_MAX_BODY_BYTES` get
Cloudflare's 403 before reaching the Worker. `bun run waf`
(`scripts/cloudflare/cloudflare-waf.ts`) shows the diff, `--check` exits 1 on
drift, `--apply` applies; it only touches rules whose `ref` starts with
`teak-api-`. Needs `CLOUDFLARE_API_TOKEN` with Zone: Read and Zone WAF: Edit
(Zone WAF: Read for a dry run or `--check`).

**Edge identity** (`src/edge/edgeIdentity.ts`) picks a rate-limit bucket
(`user:`, `workos:` or `ip:`) for limiting only; the backend still
authenticates. Key owners come from teak-api's `EdgeRouter.identity` over
`TEAK_API_EDGE` (a read-only D1 lookup), or on self-host from
`POST /edge/v1/identity` on `API_UPSTREAM_ORIGIN`, signed with
`FILES_SIGNING_SECRET`; answers are cached in the `EDGE_IDENTITY` KV
namespace (five minutes, a minute for an unknown credential). Revoking a key, deleting an
account or disconnecting an OAuth app calls the `purge-edge-identity` op.

**Edge rate limits** (`src/edge/edgeRateLimit.ts`): `API_REQUEST_LIMITER`
(120/min) and `UNKNOWN_CREDENTIAL_LIMITER` (60/min), matching the backend's
`publicApiRequests` and `invalidApiAuth` (a test checks). A charged request is forwarded with `x-teak-edge-rate-limit`
so the backend (`packages/convex/edgeIdentity.ts`,
`apps/api-worker/src/auth/rateLimits.ts`) skips its own charge; a client's
own copy of that header is always dropped. Card creation, reprocess and API
key creation limits stay in the backend.

**MCP at the edge** (`src/edge/mcpEdge.ts`): for a request charged to a
`user:` identity, the Worker answers notifications, `tools/list`,
`resources/list`, `resources/templates/list` and `ping` itself from
`packages/convex/shared/mcp/protocol.ts`, which both backends use.
`initialize`, `resources/read`, tool calls and every request without a known
user are forwarded.

## Internal ops

Signed `POST /__ops/v1` (≤1 MiB, `FILES_OP_MAX_BODY_BYTES`); `HEAD` and `GET`
never run an op. `@teak/files-protocol` holds the boundary for both sides:

- `FILES_NETWORK_OP_SPECS` are the ops a backend may call; the Worker's own
  ops (`src/opSpecs.ts`) run only in process via `callFilesOp`.
- `readFilesOpOutcome` (`src/outcome.ts`) reads answers. Tell AI failures by
  code (`AI_CAPACITY`, `AI_INVALID_OUTPUT`), never by provider text.
- Bad parameters throw `InvalidOpInput` (`src/opFailure.ts`) →
  `INVALID_INPUT`; anything unexpected is a retryable `INTERNAL`.

| Op | Notes |
| --- | --- |
| `analyze-image` | Dimensions, colors, EXIF (`fileMetadata.exif`; GPS never read). Writes nothing. |
| `build-export` | Resumable multipart ZIP via client-zip (`src/archives/export.ts`) |
| `inspect` | ZIP by ranged reads; `pdf` mode runs `pdftotext` in the renderer (≤100 MiB, 50 pages, 512 KiB) |
| `create-`/`complete-`/`abort-multipart` | Signed `PUT /__uploads/v1/...` per exact part, up to `FILES_MULTIPART_MAX_PARTS` |
| `finalize-upload`, `finalize-image-upload`, `extract-import-files` | Move pending objects to their keys |
| `delete-object`, `delete-objects` | ≤100 keys, missing counts as success; durable deletion goes through `OBJECT_DELETIONS` |
| `head-object`, `list-objects`, `cleanup-stale-pending-uploads` | In process only; `users/` or `dev/users/` (production accepts both) |
| `generate-text-metadata`, `generate-link-metadata`, `generate-image-metadata` | Answer a BCP 47 `language` (`normalizeAiLanguage`); saved as `cards.aiLanguage` with `AI_METADATA_PROMPT_VERSION` |
| `store-onboarding-files` | Copies `assets/onboarding/` (`ASSETS` binding, `run_worker_first: true`, so nothing is public) to the backend's keys; all or nothing per card |
| `embed-upsert`, `vector-delete`, `vector-query`, `vector-similar` | See "Card embeddings" |
| `capture-screenshot`, `render-pdf-thumbnail`, `extract-video-frame`, `probe-media`, `process-audio` | See "Rendering and media" |
| `store-remote-asset`, `fetch-link-page` | See "Link fetcher Container" |
| `capabilities` | What the Worker supports (read by the readiness check) |

## Rendering and media

Rendering never falls back to another renderer. Ops answer
`RENDERER_UNAVAILABLE` (503, retryable) when Browser Run or the renderer is
missing, busy or failing; `UNSUPPORTED` (415) only for unrenderable sources;
`PAYLOAD_TOO_LARGE` (413) over 100 MiB.

- `capture-screenshot` renders `htmlGzipBase64` offline on Browser Run
  (`BROWSER`) with every request aborted, or a link's saved copy
  (`archiveKey`).
- `extract-video-frame` writes one frame, plus a hover sprite with
  `scrubDestinationKey`. `process-audio` makes waveforms and, with
  `transcribe`, a Whisper transcript (on Whisper error 3030 it converts and
  retries once); a failed transcript still stores the waveform.
- Browser Run sessions are shared per account
  (`src/media/browserSessions.ts`). `src/rendering.test.ts` drives a local
  Chrome (set `CHROME_PATH` on macOS).

### Media renderer Container

`container/` is a Bun binary on Alpine with ffmpeg and poppler-utils; the
header of `container/src/server.ts` is the HTTP contract. The
`MediaRenderer` Durable Object (`src/media/mediaRenderer.ts`) runs it with
`enableInternet: false`; `src/media/containerPool.ts` spreads jobs over
`renderer-0` to `renderer-<MEDIA_RENDERER_INSTANCES - 1>`;
`src/media/rendererClient.ts` checks every output before storing. It has no
R2 access.

- **Security.** Keep ffmpeg's hardening flags (`-protocol_whitelist
  file,pipe`, demuxer allow-list, `-threads 1`, `-max_alloc`, `prlimit`);
  `bun test container/src` asserts them.
- **Limits.** One job per instance (else 503 `busy`). `max_instances` (4
  production, 2 development) must equal `MEDIA_RENDERER_INSTANCES`.
- **Deploying.** `wrangler deploy` builds `container/Dockerfile`, so it needs
  Docker. The image rolls out after the Worker;
  `check-files-readiness.ts --wait` holds the backend deploy until a renderer
  answers `/health` with the current protocol.
- **Testing.** The CI `renderer` job runs the image with
  `--cpus 0.25 --memory 1g` against `container/test`
  (`container/test/fixtures/generate.sh`). Locally:
  `PORT=18080 WORK_DIR=$(mktemp -d) bun container/src/server.ts` (needs
  ffmpeg and poppler) and `RENDERER_URL=http://localhost:18080`. In a Claude
  Code cloud session use `scripts/dev/cloud-docker-build.sh`; `wrangler dev`
  builds there through `scripts/dev/cloud-docker.sh` (`development.mdx`,
  "Cloud sessions in detail").

### Link fetcher Container

`fetcher/` (`LINK_FETCHER`, `src/media/linkFetcher.ts`) is the only Container
with internet, guarded by `packages/files-protocol/src/ssrf.ts` and
`fetcher/src/pinnedFetch.ts` (connects only to checked addresses).

- `store-remote-asset` downloads preview images and social media into R2
  (`FILES_REMOTE_ASSET_MAX_BYTES`: 20 MiB images, 50 MiB videos).
- Card processing sends user-URL requests one hop at a time to `POST /hop`
  (`src/media/pinnedHop.ts`, `fetcher/src/hop.ts`); podcast audio uses
  `POST /hop-stream` (≤100 MB), written through the deletion gate.
- `fetch-link-page` (`POST /fetch-page`, `fetcher/src/fetchPage.ts`) fetches
  and decodes a page and matches selectors with
  `packages/files-protocol/src/staticHtml.ts`, falling back to an offline
  Browser Run render (`src/media/linkPage.ts`). Refusals (`blocked_url`,
  `http_error`, `unsupported_type`, `too_large`, `fetch_failed`) are results;
  `blocked_url` and a definitive 4xx fail the preview, anything else retries.
  Pages are cached 24 hours in `LINK_PAGE_CACHE` (never `no-store`/`private`
  pages or refusals); a refresh sends `fresh` to skip it.
- The image builds from the repository root (`image_build_context`);
  `fetcher/Dockerfile.dockerignore` sends only what it needs.

## Imports

- `index-import-source` pages a source and binds its ETag;
  `read-import-markdown` reads one entry.
- `src/archives/zip.ts` reads ZIP and ZIP64 and rejects multi-disk,
  encrypted, duplicate, traversal and unsupported entries.
- Parsers live in `src/archives/sources/` (no second parser, no S3
  fallback).
- Multipart abort is idempotent only for R2 `NoSuchUpload` (10024).

**Staging** (`src/workflows/import.ts`). Pages are deduplicated in the
Worker and written as ~8 MiB parts at `<user>/imports/<job>/staged/<n>.json`
after `import/staging:recordPage` records them in `importJobs.stagedItems`.
`import/staging:createBatch` creates cards five at a time only while the job
is still at the batch's position, so retries never duplicate. Archive files
go to `<user>/import-<job>/item-<sourceIndex>/file/<name>`. Parts are deleted
when the run ends, or by the outbox's failure handler, the next import
(`cleanupImportJob`) or account deletion. The error report goes to
`<user>/imports/<job>/error-report.txt`.

**Rollback:** keep the optional `importJobs.sourceEtag` field in the schema
while reverting callers; a schema that rejects stored ETags needs a separate,
explicitly approved data migration. Keep the compatible Worker deployed while
backend callers roll back.

## Card embeddings

`CARD_VECTORS_0` binds `teak-cards-0`, one namespace per user; details in
architecture.mdx, "Search by meaning in detail". Ops are in
`src/ai/vectors.ts`; `vector-similar` answers `found: false` for a card with
no vector in the namespace, so no user can search with another's card.

## Background work

Workflows (`src/workflows/entrypoints.ts`) start from the backend's outbox:
teak-api calls `TeakApiBackground.dispatch`; Convex
(`packages/convex/workflowDispatch.ts`) calls the `dispatch` op. Resends are
safe (an existing instance ID counts as started). Deletions go on
`OBJECT_DELETIONS`; backend analytics events ride along as `analytics-event`
items.

Steps call the backend through `src/convexRpc.ts`: runs with `vault` use
teak-api's `WorkflowGateway` (`TEAK_API_GATEWAY`); runs with `convexSiteUrl`
use Convex's signed `POST <convex.site>/__workflow/v1`
(`packages/convex/workflowGateway.ts`, allow-list
`packages/convex/workflows/rpcAllowlist.ts`).

- Every card-processing write carries the run's processing revision; a write
  for an older revision ends the run as skipped.
- `ConvexRpc.batch` runs up to 16 ops in one transaction; a guarded batch may
  only write the guard's card (403 `guard_mismatch`).
- Raw provider data goes to R2 (`rawMetadata.ts`; rules in
  `.agents/runbooks/convex-costs.md`, "Raw provider metadata").
- A `NonRetryableError` reaches the workflow as a plain `Error` whose message
  starts with `NonRetryableError: `.
- Test engine-dependent behavior in
  `src/workflows/cardProcessing/engine.test.ts` (real Workflows engine, no
  account); other tests use `src/test/fakeStep.ts`. On the local stack, Local
  Explorer shows each run's steps
  (`.agents/skills/verify-teak/features/card-processing.md`).

**Kill switches** (secrets, no deploy needed):

- `AI_PAUSED=true` (`bunx wrangler secret put AI_PAUSED`) pauses every AI step
  (`src/ai/aiGate.ts`). On a Convex backend also run
  `bunx convex env set --prod AI_PAUSED true` so search skips relevance. To
  resume, delete the secret and run `bunx convex env remove --prod AI_PAUSED`.
- `LINK_FETCH_PAUSED=true` stops link page fetches.

**Workflow RPC secret.** Each Convex deployment holds its own
`WORKFLOW_RPC_SECRET` ("Secrets and local vars"), so development can't call
production's gateway. A run's deployment must be in `CONVEX_SITE_URLS`.

### Cron Triggers

`src/scheduled/cron.ts` runs each task for every deployment in
`CONVEX_SITE_URLS`; teak-api runs its own crons. Schedules live in
`packages/convex/cronSchedules.ts` (`runsOn: "cloudflare"`) and must equal
`triggers.crons` in each config (a test checks). Development sets
`CRON_PROFILE=development` and uses each task's `devSchedule`.

| Cron (UTC) | Task |
| --- | --- |
| `0 2 * * *` | Card cleanup |
| `0 3 * * *` | Export cleanup, `cleanup-inbound-email-receipts`, `cleanup-finished-link-pastes` |
| `0 4 * * 1` | Orphan sweep, `sweep-stale-pending-uploads` |
| `0 */6 * * *` | `ai-metadata-backfill` into `AI_BACKFILL` |
| `15 * * * *` | `cleanup-expired-folder-rule-runs` |
| `45 * * * *` | `reconcile-workflows` and the hourly cleanups (`src/scheduled/hourlyCleanup.ts`) |

`reconcile-workflows` (`src/scheduled/workflowReconcile.ts`) reports silent
runs that completed or errored, and resends rows whose instance is missing.
Every task is safe to repeat. `check-files-readiness.ts` holds the backend
deploy until `capabilities` lists every `runsOn: "cloudflare"` task.

### R2 events and pending uploads

The bucket's event notification sends objects under `users/` and
`dev/users/` to `R2_EVENTS` (`teak-r2-events`, `teak-r2-events-dev`).
`src/queues/r2Events.ts` deletes pending uploads
(`.../cards/upload-pending-v2/`) still unfinalized after 24 hours; the weekly
cron's `cleanup-stale-pending-uploads` sweep is the backstop.

### AI usage

Card AI calls write to `AI_USAGE` (`teak_ai_usage`, `teak_dev_ai_usage` in
development) via `meteredAiRun` (`src/ai/aiUsage.ts`, prices in
`src/ai/aiPricing.ts`); query it with the Analytics Engine SQL API.

### Exports and R2 lifecycle

Exports live under `exports/<userHash>/` (`dev/exports/` in development).
The backend deletes them after 7 days; an R2 lifecycle rule (8 days) is the
backstop.

`scripts/cloudflare/cloudflare-r2-lifecycle.ts` holds both buckets' lifecycle
rules and event notifications. `bun run r2:lifecycle` shows the diff,
`--check` exits 1 on drift, `--apply` applies; it only touches rules starting
with `teak-` (the hand-made `expire-exports` and `expire-dev-exports` can go
once those exist). Needs `CLOUDFLARE_API_TOKEN` with Workers R2 Storage: Edit
and Queues: Read (R2 Read for a dry run or `--check`); queues must exist
before `--apply`.

## Single-file signed uploads

`PUT /__upload/v1/<key>?exp&sig&ct[&sz]` (`src/storage/upload.ts`): the HMAC
binds method, key, expiry (≤15 minutes), content type and, when known, size.
Keys must sit under `users/<id>/` or `dev/users/<id>/` with no traversal.

## Save by email

The `email()` handler (`src/email`) turns mail to
`save@<INBOUND_EMAIL_DOMAIN>` into cards. Email Routing on `in.teakvault.com`
and `in-dev.teakvault.com` has a literal `save@` rule with action **Send to a
Worker** (`core-worker` or `core-worker-dev`), with Subaddressing on. What
mail is accepted: architecture.mdx, "Save by email"; setup: self-hosting.mdx,
"Save by email".

1. Only `save@` (any `+tag`) is accepted; automated mail is dropped; over
   25 MiB is refused. Nothing is ever sent back.
2. The **topmost** authentication header must be Cloudflare's
   (`mx.cloudflare.net`) with `dmarc=pass` for the From domain
   (`src/email/auth.ts`).
3. `src/email/target.ts` hands it to teak-api's `InboundEmail` when
   `TEAK_API_INBOUND` is bound, else POSTs `/inbound/email` on the first
   `CONVEX_SITE_URLS` deployment, signed with `EMAIL_INBOUND_SIGNING_SECRET`
   (`packages/files-protocol/src/inboundEmail.ts`). `404 unknown_sender` is
   refused; `5xx` is tried three times, then the handler throws so the sender
   retries. A per-message receipt makes retries safe.
4. Attachments (`src/email/attachments.ts`) are PUT to this
   Worker's signed upload URLs and finalized into cards; a transient failure
   throws so the whole email is retried.

| Name | Kind | Production | Development |
| --- | --- | --- | --- |
| `INBOUND_EMAIL_DOMAIN` | var | `in.teakvault.com` | `in-dev.teakvault.com` |
| `MAX_BODY_BYTES` | var | `1048576` | `1048576` |
| `EMAIL_INBOUND_SIGNING_SECRET` | secret | not set | its own value |

Production hands mail to teak-api over `TEAK_API_INBOUND` and needs no
secret. Without that binding (development, self-host) the handler posts to
the first deployment in `CONVEX_SITE_URLS`, signed with
`EMAIL_INBOUND_SIGNING_SECRET`, set on both the deployment and the Worker.

**Rollback:** disable the subdomain's `save@` rule (or Email Routing on the
subdomain). The backend can stay deployed.

Tests: `src/email/*.test.ts` with `.eml` fixtures in `src/email/fixtures/`
and `src/test/emailSupport.ts`.

## Traces

All three configs trace every invocation (`observability.traces`,
`head_sampling_rate: 1`; `src/deployment.test.ts` keeps it);
`observability.enabled` alone only turns on logs. Read them in the dashboard
under Observability > Traces.

Spans don't carry step names: match a run's `do` spans by order against
`wrangler workflows instances describe`. Search by card ID; the instance ID
(`card-<cardId>-<rev>`) is only on the Logs tab. Query strings are
`REDACTED`.

## Commands

```bash
bun install
bun test            # unit + handler tests, plus container/src
bun run cf-typegen  # refresh worker-configuration.d.ts after a Wrangler config change
bun run cf-typegen:check  # fail if it is stale (Unit Tests runs it)
bun run typecheck   # the Worker and the Containers
bunx wrangler deploy --dry-run --outdir /tmp/out   # bundle size check; builds the
                    # renderer image, so it needs Docker (add
                    # --containers-rollout=none to check the Worker alone)
bun run deploy      # wrangler deploy (creates the files.teakvault.com custom domain)

# Local development
bun run dev              # wrangler dev --remote with the development config (runs on Cloudflare);
                         # needs development/.dev.vars: bun run sync:cloudflare-dev --isolated
bun run dev:local        # wrangler dev (isolated Miniflare, low-fidelity Images)
# Or from repo root:
bun run dev core         # same as bun run dev here
bun run dev core:local   # same as dev:local

# Config parity (read-only, never prints secrets)
bun run check:cloudflare     # Convex prod/dev parity and dev storage state
bun run sync:cloudflare-dev  # writes the dev signing secret to ignored .dev.vars

# Development Worker
bun run deploy:development               # workers.dev only, no route; builds the containers, so needs Docker
bun run sync:cloudflare-dev --isolated   # from repo root; writes development/.dev.vars
```

- The repo-root local stack is in `development.mdx`.
- Queue consumers don't run under `wrangler dev --remote`: test deletions,
  upload cleanup and the AI backfill on the deployed `core-worker-dev`.
- `wrangler dev` needs a running Docker daemon for the renderer. Without it,
  set `"dev": { "enable_containers": false }` in your local copy of the
  config; media jobs then answer `RENDERER_UNAVAILABLE`.
- Workers Builds deploys both Workers from `main`; run `deploy:development`
  by hand only to bootstrap or test a branch.

**Deploy order.** Deploy Worker ops before their backend callers. Backend
Deploy runs `bun run scripts/setup/check-files-readiness.ts --prod --wait`,
which waits up to ten minutes for `capabilities` to list them.

## Secrets and local vars

`FILES_SIGNING_SECRET` and `WORKFLOW_RPC_ROOT_SECRET` are under
`secrets.required` in every config, and `EMAIL_INBOUND_SIGNING_SECRET` in the
development and self-host ones: a deploy fails while one is missing, and
`wrangler dev` loads only those from `.dev.vars`.

- `EMAIL_INBOUND_SIGNING_SECRET`: one value per environment, set on the
  Convex deployment and the Worker (`bunx wrangler secret put
  EMAIL_INBOUND_SIGNING_SECRET`). Production doesn't hold it.
- `FILES_SIGNING_SECRET`: must match its Convex deployment
  (`bunx wrangler secret put FILES_SIGNING_SECRET`).
- `WORKFLOW_RPC_ROOT_SECRET`: Worker-only; never copy it to Convex. Set it
  with `bunx wrangler secret put WORKFLOW_RPC_ROOT_SECRET`, then for each
  deployment in `CONVEX_SITE_URLS` run
  `WORKFLOW_RPC_ROOT_SECRET=… bun scripts/cloudflare/workflow-rpc-secret.ts https://<deployment>.convex.site`
  and `bunx convex env set WORKFLOW_RPC_SECRET <output>` there. Until then its
  background work stays queued.
- `AI_PAUSED`, `LINK_FETCH_PAUSED`: optional kill switches ("Background
  work"); delete to resume.
- `POSTHOG_PROJECT_TOKEN`: a plain var in production's `wrangler.jsonc`;
  development has none.

Add `--config development/wrangler.jsonc` to any `wrangler secret put` for
the development Worker.

Local files (ignored, never commit):

- `apps/core-worker/.dev.vars`: per-developer `wrangler dev` overrides. Dev
  routing (`R2_KEY_PREFIX`, `FILES_BASE`) lives in Convex env, not here.
- `apps/core-worker/development/.dev.vars`: the development Worker's key.
  `sync:cloudflare-dev --isolated` and `bun run dev` refuse to run unless
  Convex dev uses the isolated Worker, bucket and its own signing key.

## Development Worker and storage isolation

Convex dev (`reminiscent-kangaroo-59`) uses the development Worker:
`FILES_BASE=https://core-worker-dev.praveenjuge.workers.dev`,
`R2_KEY_PREFIX=dev/`, bucket `teak-files-development-20261006`, vector index
`teak-dev-cards-0`, and its own `FILES_SIGNING_SECRET` and
`WORKFLOW_RPC_SECRET`.

- Production's `CONVEX_SITE_URLS` lists only production: two Workers serving
  one deployment would both run its crons and reconcile each other's runs as
  missing.
- The development config binds only development resources, no route and no
  secret (`src/deployment.test.ts`,
  `scripts/dev/core-worker-dev-boundary.test.ts`). Isolated dev must never
  reuse a production credential; `bun run check:cloudflare` checks the key
  differs and blocks mixing with the older shared routing
  (`https://files.teakvault.com` with the production key).
- `FILES_BASE=https://core-worker-dev.praveenjuge.workers.dev FILES_SIGNING_SECRET=… bun scripts/setup/check-files-readiness.ts`
  proves the key and every binding.
- Dev builds allow this origin in the web CSP and media recovery; production
  builds never do. If it changes, update `DEVELOPMENT_FILES_ORIGIN` and its
  client copies together (a drift test checks).

**Rollback:** restore the three old dev Convex values and add the dev origin
back to production's `CONVEX_SITE_URLS`; files saved since the switch would
then be missing.

## Rollback

Workers Builds deploys both Workers from `main`. A Convex backend needs
`FILES_BASE` and `FILES_SIGNING_SECRET` for ops. Section rollbacks: "Imports"
(staging), "Save by email", "Development Worker and storage isolation".
