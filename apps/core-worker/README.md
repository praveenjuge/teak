# @teak/core-worker

Teak's one Cloudflare Worker: the backend (app API, public API, MCP, D1 and
each account's vault, in `src/backend`), file delivery, uploads, card
processing, imports, exports, Save by email, background work and the API/MCP
edge proxy. How it fits with the apps, and the backend's layout and rules:
`apps/docs/content/docs/(open-source)/architecture.mdx`.
Self-hosting it: `apps/docs/content/docs/(open-source)/self-hosting.mdx`,
"Core Worker". This file covers operating Teak's own deployments.

| Worker | Config | Notes |
| --- | --- | --- |
| `core-worker` (production) | `wrangler.jsonc` | Serves `files.teakvault.com` from `teak-files-prod`, and `teakvault.com/api` and `/mcp`. Container apps keep their `teak-files-proxy-*` names; renaming would create new apps. |
| `core-worker-dev` (development) | `development/wrangler.jsonc` | workers.dev only, files only (no D1, vaults, API or Save by email); container apps `teak-files-dev-*`. See "Development Worker and storage isolation". |
| self-hosted | `self-host/wrangler.jsonc` | `bun run deploy:self-host` deploys an ignored copy, `self-host/wrangler.deploy.jsonc`, because Wrangler writes resource IDs back into the config it deployed. |

Rules for changing it (generated copies, typegen, migrations, step names)
are in the `teak-core-worker` skill; the backend's design is in
architecture.mdx, "Core Worker".

**Gotchas.**

- File links are HMAC-signed (`buildSignedWorkerFileUrl`) and cached with
  `FILES_PRIVATE_CACHE_CONTROL` (a day less than a link lasts). R2 and the
  Cache API answer `Range` and `If-None-Match` themselves (`BUCKET.get` with
  `onlyIf` and `range` set to the request's headers). An edge-cache hit first
  `head`s the object, so deleted objects 404 while a link is still valid. The
  bucket is never public. `/__health` is an unauthenticated liveness probe.
- AI Gateway (`AI_GATEWAY_ID`, `src/ai/aiGateway.ts`) calls set
  `collectLog: false` (prompts hold card content) and `skipCache: true`, and
  the gateway retries a failed call (`retries`); without a gateway a call is
  tried once and the workflow step's retries take over.
  Whisper bypasses the gateway (no streamed bodies). A named gateway must
  exist before a deploy that names it.
- The Worker needs Workers Paid: `cpu_ms` 5 minutes and `subrequests` 20,000
  let a 10,000-file export run in one request.

## Public API and MCP proxy

`src/edge/apiProxy.ts` is the only way `teakvault.com/api`, `/mcp` and the
OAuth discovery documents reach the backend (architecture.mdx, "Public API
and MCP"). Zone routes in `wrangler.jsonc` catch them ahead of `teak-site`;
without them these paths 404. Requests go to the backend in process
(`/api/<path>` → `/<path>`, bare `/api` → `/v1`). No `API_PUBLIC_HOST` means
no API (development sets none).

Bodies over `API_PROXY_MAX_BODY_BYTES` (20,000,000) get 413.
`src/edge/apiProxy.test.ts` checks every proxied path's upstream URL.

**WAF.** `waf/rules.ts` holds the zone's one custom rule: `/api` and `/mcp`
requests whose `Content-Length` exceeds `API_PROXY_MAX_BODY_BYTES` get
Cloudflare's 403 before reaching the Worker. `bun run waf`
(`scripts/cloudflare/cloudflare-waf.ts`) shows the diff, `--check` exits 1 on
drift, `--apply` applies; it only touches rules whose `ref` starts with
`teak-api-`. Needs `CLOUDFLARE_API_TOKEN` with Zone: Read and Zone WAF: Edit
(Zone WAF: Read for a dry run or `--check`).

**Edge rate limits** (`src/edge/edgeRateLimit.ts`): before it buffers a
body, the edge checks a request's credential with the backend's own
`authorizeV1` (`backendEdge(...).authorize`, read-only D1) and charges
`API_REQUEST_LIMITER` (120/min, by Teak user, or by address without a
credential) or, for a credential that doesn't check out,
`UNKNOWN_CREDENTIAL_LIMITER` (60/min, by address, IPv6 per /64). These match
the backend's `publicApiRequests` and `invalidApiAuth` (a test checks). It
hands the caller and the limit it charged to the backend beside the request,
in the same invocation (`src/backend/auth/edgeHandoff.ts`), so the backend
doesn't check the credential again; nothing a client sends can set it. The
bindings count per location, so they are only a coarse first layer: the
backend charges every key or Connect request to the caller's exact
`publicApiRequests` bucket in their vault too (`src/backend/auth/rateLimits.ts`;
a lone MCP message before it runs, with the edge's JSON-RPC 429). A revoked
key or disconnected app is refused on its next request. Card creation,
reprocess and API key creation limits stay in the backend.

**MCP** (`src/backend/mcp/server.ts`): stateless Streamable HTTP through the
Agents SDK's `createMcpHandler` over the MCP SDK's `Server`, which negotiates
the protocol version and frames answers (Server-Sent Events for 2025-era
clients). The tools are `packages/shared/mcp/catalog.ts`; each call runs its
`/v1` operation through `serveV1Operation`.

## Internal ops

Ops have no HTTP route: the backend calls them over `CORE` (`callCoreOp`),
Workflows and queues in process (`runOp` in `src/ops.ts`, via
`callFilesOp`). Shared types are in `@teak/files-protocol`:

- `CoreOps` (`src/index.ts`) has one typed RPC method per op the backend
  calls (`core.embedUpsert(params)`); `src/opSpecs.ts` types every op, the
  Worker's own included. The caller sets the timeout (`callCoreOp`).
- `filesOpOutcome` turns a decline (`NOT_FOUND`, `PAYLOAD_TOO_LARGE`,
  `UNSUPPORTED`, or the caller's own codes) into `{ kind: "declined" }`;
  other failures throw. A step keeps only an error's message, which starts
  with the code (`filesOpErrorCode` reads it back). Tell AI failures by code
  (`AI_CAPACITY`, `AI_INVALID_OUTPUT`), never by provider text.
- Bad parameters throw `InvalidOpInput` (`src/opFailure.ts`) →
  `INVALID_INPUT`; anything unexpected is a retryable `INTERNAL`.

| Op | Notes |
| --- | --- |
| `analyze-image` | Dimensions, colors, EXIF (`fileMetadata.exif`; GPS never read). Writes nothing. |
| `build-export` | Resumable multipart ZIP via client-zip (`src/importExport/export.ts`) |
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
| `capabilities` | What the Worker supports and which bindings it has |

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
  Docker. The image rolls out after the Worker, so media ops answer
  `RENDERER_UNAVAILABLE` (and retry) until a renderer is up.
- **Testing.** The CI `renderer` job runs the image with
  `--cpus 0.25 --memory 1g` against `container/test`
  (`container/test/fixtures/generate.sh`). Locally:
  `PORT=18080 WORK_DIR=$(mktemp -d) bun container/src/server.ts` (needs
  ffmpeg and poppler) and `RENDERER_URL=http://localhost:18080`. In a Claude
  Code cloud session build with `scripts/dev/cloud-docker.sh local-build`
  (`development.mdx`, "Cloud sessions in detail").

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
- `src/importExport/zip.ts` reads ZIP and ZIP64 and rejects multi-disk,
  encrypted, duplicate, traversal and unsupported entries.
- Parsers live in `src/importExport/sources/` (no second parser, no S3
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

Workflows (`src/workflows/entrypoints.ts`: card processing, export and
import) start from each vault's outbox (architecture.mdx, "Background work").
Resends are safe: an existing instance ID counts as started. Deletions go on
`OBJECT_DELETIONS`; backend analytics events ride along as
`analytics-event` items.

- `Backend.batch` runs up to 16 ops (`MAX_BATCH_OPS`) in one vault
  transaction, checking the processing-revision guard once before the first.
- Raw provider data goes to R2 (`src/workflows/cardProcessing/rawMetadata.ts`).
- On the local stack, Local Explorer shows each run's steps
  (`.agents/skills/verify-teak/features/card-processing.md`).

**Kill switches** (secrets, no deploy needed):

- `AI_PAUSED=true` (`bunx wrangler secret put AI_PAUSED`) pauses every AI step
  (`src/ai/aiGate.ts`) and search's relevance ranking. Delete the secret to
  resume.
- `LINK_FETCH_PAUSED=true` stops link page fetches.

### Cron Triggers

`runCrons` (`src/backend/background/sweeps.ts`) runs every task on the
quarter-hour nearest its schedule in `packages/shared/cronSchedules.ts`,
such as the weekly `sweep-stale-pending-uploads` (`0 4 * * 1` UTC).
Development runs no backend, so its only trigger is that weekly sweep. All
are safe to repeat.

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
3. `src/email/delivery.ts` hands it to the backend in process
   (`src/backend/inbound`; payloads in
   `packages/files-protocol/src/inboundEmail.ts`). `404 unknown_sender` is
   refused; `5xx` is tried three times, then the handler throws so the sender
   retries. A per-message receipt makes retries safe.
4. Attachments (`src/email/attachments.ts`) are PUT to this
   Worker's signed upload URLs and finalized into cards; a transient failure
   throws so the whole email is retried.

| Name | Kind | Production | Development |
| --- | --- | --- | --- |
| `INBOUND_EMAIL_DOMAIN` | var | `in.teakvault.com` | `in-dev.teakvault.com` |
| `MAX_BODY_BYTES` | var | `1048576` | `1048576` |

Development has no D1 or vaults, so mail to `in-dev.teakvault.com` reaches
no account.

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

Run from `apps/core-worker`; the checks before a change lands are in the
`teak-core-worker` skill.

```bash
bunx wrangler deploy --dry-run --outdir /tmp/out   # bundle size; builds the renderer
                    # image, so needs Docker (--containers-rollout=none skips it)
bun run deploy      # D1 migrations to teak-global, then wrangler deploy
bun run dev:local   # wrangler dev alone (isolated Miniflare, low-fidelity Images)
bun run check       # read-only: production bucket and bindings in wrangler.jsonc
bun run deploy:development   # workers.dev only, no route; builds the containers
```

- The local stack (this Worker, the WorkOS emulator and the web app) is
  `bun run dev` from the repository root (`development.mdx`).
- `wrangler dev` needs a running Docker daemon for the renderer. Without it,
  set `"dev": { "enable_containers": false }` in your local copy of the
  config; media jobs then answer `RENDERER_UNAVAILABLE`.
- Workers Builds deploys this Worker from `main`; run `deploy:development`
  by hand only to bootstrap or test a branch.

## Secrets and local vars

Each config lists its secrets under `secrets.required`: a deploy fails while
one is missing, and `wrangler dev` loads only those from `.dev.vars`.
Production's are `FILES_SIGNING_SECRET`, the `POLAR_*` values,
`POSTHOG_PERSON_DELETION_API_KEY`, `WORKOS_API_KEY` and the four
`WORKOS_CONNECT_*_CLIENT_ID`s.

- `FILES_SIGNING_SECRET` (`bunx wrangler secret put FILES_SIGNING_SECRET`)
  signs file links and ops.
- `TEAK_API_ADMIN_TOKEN`: optional; without it the `/internal` admin routes
  answer 404. With it they answer at `https://teakvault.com/api/internal/...`.
- `AI_PAUSED`, `LINK_FETCH_PAUSED`: optional kill switches ("Background
  work"); delete to resume.
- `POSTHOG_PROJECT_TOKEN`: a plain var in production's `wrangler.jsonc`;
  development has none.

Add `--config development/wrangler.jsonc` to any `wrangler secret put` for
the development Worker.

Local files (ignored, never commit):

- `apps/core-worker/.dev.vars`: per-developer `wrangler dev` overrides.
- `apps/core-worker/development/.dev.vars`: the development Worker's key.

## Development Worker and storage isolation

`core-worker-dev` answers at `https://core-worker-dev.praveenjuge.workers.dev`
with bucket `teak-files-development-20261006` (keys under `dev/`), vector
index `teak-dev-cards-0` and its own `FILES_SIGNING_SECRET`.

It binds no route, D1 or vaults and never a production resource or
credential (`src/deployment.test.ts`).

- Dev builds allow this origin in the web CSP and media recovery; production
  builds never do. If it changes, update `TEAK_FILES_ORIGINS.development` in
  `packages/shared/filesOrigins.ts`.

## Rollback

Workers Builds deploys this Worker from `main`. The backend needs
`FILES_BASE` and `FILES_SIGNING_SECRET` for ops. D1 migrations aren't rolled
back, so a rolled-back Worker runs against a database a newer one migrated. Section rollbacks: "Imports" (staging),
"Save by email".
