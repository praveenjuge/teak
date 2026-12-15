# Operating the Core Worker

Last reviewed: 2026-12-08

Teak's own deployments of `apps/core-worker`. How it is built is "Core Worker (`apps/core-worker`)" in `apps/docs/content/docs/(open-source)/workspaces.mdx`; self-hosting it is "Core Worker" in `apps/docs/content/docs/(open-source)/self-hosting.mdx`; the rules for changing it are the `teak-core-worker` skill.

| Worker | Config | Notes |
| --- | --- | --- |
| `core-worker` (production) | `apps/core-worker/wrangler.jsonc` | Serves `files.teakvault.com` from `teak-files-prod`, and `teakvault.com/api` and `/mcp`. Container apps keep their `teak-files-proxy-*` names; renaming would create new apps. |
| self-hosted | `apps/core-worker/self-host/wrangler.jsonc` | `bun run deploy:self-host` deploys an ignored copy, `self-host/wrangler.deploy.jsonc`, because Wrangler writes resource IDs back into the config it deployed. |

The Worker needs Workers Paid: `cpu_ms` 5 minutes and `subrequests` 20,000 let a 10,000-file export run in one request. A named AI gateway must exist before a deploy that names it.

## Deploying

Workers Builds deploys `core-worker` from `main` with `bun run deploy` (D1 migrations to `teak-global`, then `wrangler deploy`). D1 migrations aren't rolled back, so a rolled-back Worker runs against a database a newer one migrated. The renderer image rolls out after the Worker, so media ops answer `RENDERER_UNAVAILABLE` (and retry) until a renderer is up.

From `apps/core-worker`:

```bash
bunx wrangler deploy --dry-run --outdir /tmp/out   # bundle size; builds the renderer
                    # image, so needs Docker (--containers-rollout=none skips it)
bun run dev:local   # wrangler dev alone (isolated Miniflare, low-fidelity Images)
```

There is no deployed development Worker (`core-worker-dev` was retired on 2026-12-08). To try a branch against real Workers AI or Vectorize, run `bun run dev` after `bunx wrangler login`: the local stack then uses remote bindings to the development index `teak-dev-cards-0` and AI Gateway `teak-files-development`. In a Claude Code cloud session, build the containers with `scripts/dev/cloud-docker.sh local-build`.

## Entrypoints and caching

- `FileReads` (Workers Cache on, `exports` in `wrangler.jsonc`): whole-file GETs and thumbnails on `files.teakvault.com`. The default entrypoint checks the signature, then hands the request on; a hit never runs the Worker. Responses carry `Cloudflare-CDN-Cache-Control` (no longer than the link's `exp`) and a `Cache-Tag` per R2 object (`src/storage/fileCache.ts`); freezing or deleting an object purges its tag. Ranges, HEADs and exports skip it. Check `Cf-Cache-Status` on a file URL to see it working. To turn it off, set `"cache": { "enabled": false }` on `FileReads` and deploy.
- `WebReads` (no cache): teak-frontend's `BACKEND` binding. Page renders' `/v1` GETs go straight to the backend; anything else falls back to the public path.
- Session owner lookups (`src/backend/auth/sessionOwner.ts`) are cached 30 s per isolate and read teak-global's nearest replica first; a refusal is confirmed on the primary. Read replication is a database setting (D1 > teak-global > Settings).

## Secrets and kill switches

Each config lists its secrets under `secrets.required`: a deploy fails while one is missing, and `wrangler dev` loads only those from `.dev.vars`. Production's are `FILES_SIGNING_SECRET`, the `POLAR_*` values, `POSTHOG_PERSON_DELETION_API_KEY`, `WORKOS_API_KEY` and the four `WORKOS_CONNECT_*_CLIENT_ID`s. `.agents/guides/environment.md` covers every credential.

- `TEAK_API_ADMIN_TOKEN`: optional; without it the `/internal` admin routes answer 404. With it they answer at `https://teakvault.com/api/internal/...`.
- `AI_PAUSED=true` pauses every AI step and search's relevance ranking; `LINK_FETCH_PAUSED=true` stops link page fetches. Set with `bunx wrangler secret put <NAME>`; delete the secret to resume. No deploy needed.
- `POSTHOG_PROJECT_TOKEN` is a plain var in production's `wrangler.jsonc`.

`apps/core-worker/.dev.vars` (ignored) holds per-developer `wrangler dev` overrides.

## Zone and bucket settings

- **WAF.** `apps/core-worker/waf/rules.ts` holds the zone's custom rules: oversized `/api` and `/mcp` bodies get 403, and so do scanner paths (dotfiles other than `/.well-known/`, `.php`, `/wp-`) on `/api`, `/mcp` and `files.teakvault.com`. `bun run waf` (`scripts/cloudflare/cloudflare-waf.ts`) shows the diff, `--check` exits 1 on drift, `--apply` applies; it only touches rules whose `ref` starts with `teak-api-`. Needs `CLOUDFLARE_API_TOKEN` with Zone: Read and Zone WAF: Edit (Zone WAF: Read for a dry run or `--check`).
- **R2 lifecycle and events.** `scripts/cloudflare/cloudflare-r2-lifecycle.ts` holds the bucket's lifecycle rules (exports expire after 8 days, a day after the backend deletes them) and event notifications (`users/` and `dev/users/` to `teak-r2-events`). `bun run r2:lifecycle` shows the diff, `--check` exits 1 on drift, `--apply` applies; it only touches rules starting with `teak-` (the hand-made `expire-exports` and `expire-dev-exports` can go once those exist). Needs `CLOUDFLARE_API_TOKEN` with Workers R2 Storage: Edit and Queues: Read (R2 Read for a dry run or `--check`); queues must exist before `--apply`.
- **AI usage**: requests, tokens and cost are in the AI Gateway's analytics (gateway `AI_GATEWAY_ID`); per-user cost is PostHog `$ai_generation`. The Analytics Engine dataset `teak_ai_usage` stopped getting rows on 2026-12-09 (Analytics Engine keeps three months).

## Save by email

Email Routing on `in.teakvault.com` has a literal `save@` rule with action **Send to a Worker** (`core-worker`), with Subaddressing on. `INBOUND_EMAIL_DOMAIN` is `in.teakvault.com` and `MAX_BODY_BYTES` is `1048576`.

**Rollback:** disable the subdomain's `save@` rule (or Email Routing on the subdomain). The backend can stay deployed.

## Traces

Read them in the dashboard under Observability > Traces. Search by card ID; the Workflow instance ID (`card-<cardId>-<rev>`) is only on the Logs tab. Query strings are `REDACTED`. On the local stack, Local Explorer shows each run's steps (`.agents/skills/verify-teak/features/backend.md`).

## Rollback

The backend needs `FILES_BASE` and `FILES_SIGNING_SECRET` for ops. For imports, keep the optional `importJobs.sourceEtag` field in the schema while reverting callers; a schema that rejects stored ETags needs a separate, explicitly approved data migration.
