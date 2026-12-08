# Operating the Core Worker

Last reviewed: 2026-12-08

Teak's own deployments of `apps/core-worker`. How it is built is "Core Worker (`apps/core-worker`)" in `apps/docs/content/docs/(open-source)/architecture.mdx`; self-hosting it is "Core Worker" in `apps/docs/content/docs/(open-source)/self-hosting.mdx`; the rules for changing it are the `teak-core-worker` skill.

| Worker | Config | Notes |
| --- | --- | --- |
| `core-worker` (production) | `apps/core-worker/wrangler.jsonc` | Serves `files.teakvault.com` from `teak-files-prod`, and `teakvault.com/api` and `/mcp`. Container apps keep their `teak-files-proxy-*` names; renaming would create new apps. |
| `core-worker-dev` (development) | `apps/core-worker/development/wrangler.jsonc` | workers.dev only, files only (no D1, vaults, API or Save by email); container apps `teak-files-dev-*`. |
| self-hosted | `apps/core-worker/self-host/wrangler.jsonc` | `bun run deploy:self-host` deploys an ignored copy, `self-host/wrangler.deploy.jsonc`, because Wrangler writes resource IDs back into the config it deployed. |

The Worker needs Workers Paid: `cpu_ms` 5 minutes and `subrequests` 20,000 let a 10,000-file export run in one request. A named AI gateway must exist before a deploy that names it.

## Deploying

Workers Builds deploys `core-worker` from `main` with `bun run deploy` (D1 migrations to `teak-global`, then `wrangler deploy`). D1 migrations aren't rolled back, so a rolled-back Worker runs against a database a newer one migrated. The renderer image rolls out after the Worker, so media ops answer `RENDERER_UNAVAILABLE` (and retry) until a renderer is up.

From `apps/core-worker`:

```bash
bunx wrangler deploy --dry-run --outdir /tmp/out   # bundle size; builds the renderer
                    # image, so needs Docker (--containers-rollout=none skips it)
bun run dev:local   # wrangler dev alone (isolated Miniflare, low-fidelity Images)
bun run deploy:development   # workers.dev only, no route; builds the containers
```

Run `deploy:development` by hand only to bootstrap or test a branch. In a Claude Code cloud session, build the containers with `scripts/dev/cloud-docker.sh local-build`.

## Secrets and kill switches

Each config lists its secrets under `secrets.required`: a deploy fails while one is missing, and `wrangler dev` loads only those from `.dev.vars`. Production's are `FILES_SIGNING_SECRET`, the `POLAR_*` values, `POSTHOG_PERSON_DELETION_API_KEY`, `WORKOS_API_KEY` and the four `WORKOS_CONNECT_*_CLIENT_ID`s. `.agents/guides/environment.md` covers every credential.

- `TEAK_API_ADMIN_TOKEN`: optional; without it the `/internal` admin routes answer 404. With it they answer at `https://teakvault.com/api/internal/...`.
- `AI_PAUSED=true` pauses every AI step and search's relevance ranking; `LINK_FETCH_PAUSED=true` stops link page fetches. Set with `bunx wrangler secret put <NAME>`; delete the secret to resume. No deploy needed.
- `POSTHOG_PROJECT_TOKEN` is a plain var in production's `wrangler.jsonc`; development has none.

Add `--config development/wrangler.jsonc` to any `wrangler secret put` for the development Worker. Local, ignored files: `apps/core-worker/.dev.vars` (per-developer `wrangler dev` overrides) and `apps/core-worker/development/.dev.vars` (the development Worker's key).

## Development Worker

`core-worker-dev` answers at `https://core-worker-dev.praveenjuge.workers.dev` with bucket `teak-files-development-20261006` (keys under `dev/`), vector index `teak-dev-cards-0` and its own `FILES_SIGNING_SECRET`. It binds no route, D1 or vaults and never a production resource or credential (`apps/core-worker/src/deployment.test.ts`); its only Cron Trigger is the weekly pending-upload sweep. Dev builds allow its origin in the web CSP and media recovery; if it changes, update `TEAK_FILES_ORIGINS.development` in `packages/shared/filesOrigins.ts`.

## Zone and bucket settings

- **WAF.** `apps/core-worker/waf/rules.ts` holds the zone's one custom rule (oversized `/api` and `/mcp` bodies get 403). `bun run waf` (`scripts/cloudflare/cloudflare-waf.ts`) shows the diff, `--check` exits 1 on drift, `--apply` applies; it only touches rules whose `ref` starts with `teak-api-`. Needs `CLOUDFLARE_API_TOKEN` with Zone: Read and Zone WAF: Edit (Zone WAF: Read for a dry run or `--check`).
- **R2 lifecycle and events.** `scripts/cloudflare/cloudflare-r2-lifecycle.ts` holds both buckets' lifecycle rules (exports expire after 8 days, a day after the backend deletes them) and event notifications (`users/` and `dev/users/` to `teak-r2-events` and `teak-r2-events-dev`). `bun run r2:lifecycle` shows the diff, `--check` exits 1 on drift, `--apply` applies; it only touches rules starting with `teak-` (the hand-made `expire-exports` and `expire-dev-exports` can go once those exist). Needs `CLOUDFLARE_API_TOKEN` with Workers R2 Storage: Edit and Queues: Read (R2 Read for a dry run or `--check`); queues must exist before `--apply`.
- **AI usage** lands in Analytics Engine `teak_ai_usage` (`teak_dev_ai_usage` in development); query it with the Analytics Engine SQL API.

## Save by email

Email Routing on `in.teakvault.com` and `in-dev.teakvault.com` has a literal `save@` rule with action **Send to a Worker** (`core-worker` or `core-worker-dev`), with Subaddressing on. `INBOUND_EMAIL_DOMAIN` is `in.teakvault.com` in production and `in-dev.teakvault.com` in development; `MAX_BODY_BYTES` is `1048576` in both. Development has no D1 or vaults, so mail to `in-dev.teakvault.com` reaches no account.

**Rollback:** disable the subdomain's `save@` rule (or Email Routing on the subdomain). The backend can stay deployed.

## Traces

Read them in the dashboard under Observability > Traces. Search by card ID; the Workflow instance ID (`card-<cardId>-<rev>`) is only on the Logs tab. Query strings are `REDACTED`. On the local stack, Local Explorer shows each run's steps (`.agents/skills/verify-teak/features/card-processing.md`).

## Rollback

The backend needs `FILES_BASE` and `FILES_SIGNING_SECRET` for ops. For imports, keep the optional `importJobs.sourceEtag` field in the schema while reverting callers; a schema that rejects stored ETags needs a separate, explicitly approved data migration.
