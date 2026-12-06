# Self-hosting

A self-hoster deploys their own teak-api from a copy of `apps/api-worker/wrangler.jsonc` (no deploy script yet) and their own Core Worker from `apps/core-worker/self-host/wrangler.jsonc` with `bun run deploy:self-host`, taking values from the ignored `self-host/.env`. The first deploy creates the R2 bucket and KV namespaces; later deploys keep them. Nothing reports to Teak's PostHog.

## Sub-features

- `self-host-plan` checks `self-host/.env` and turns it into `--var`, `--domain` and `--route` flags.
- `self-host-secrets` uploads `self-host/.env.secrets` only with `--with-secrets`.
- `self-host-copy` deploys the ignored `self-host/wrangler.deploy.jsonc`, leaving the committed config untouched.
- `self-host-boot` serves `/__health` and a signed `capabilities` answer.
- `self-host-ai-gateway` routes Workers AI through `default`, or `AI_GATEWAY_ID`, with logging off.
- `self-host-billing-off`: `BILLING_DISABLED=true` (teak-api vars) gives everyone Pro and hides Plan.
- `self-host-telemetry`: silent without the self-hoster's own PostHog token and `TEAK_ANALYTICS_ENABLED=true`.

## How to get to it (user POV)

- `/docs/self-hosting#core-worker`: in `apps/core-worker`, copy `self-host/example.env` to `self-host/.env`, then `bun run deploy:self-host -- --with-secrets` (first) or `bun run deploy:self-host`.
- `/docs/self-hosting#billing-optional`: `BILLING_DISABLED=true` on teak-api.
- `/docs/self-hosting#telemetry-optional`: `VITE_PUBLIC_POSTHOG_PROJECT_TOKEN`, `TEAK_ANALYTICS_ENABLED`.

## Driving it with Bash and Wrangler

Preconditions: from `apps/core-worker`, a throwaway `.env` with every key `self-host/example.env` marks required, `example.com` values and `FILES_PUBLIC_ORIGIN=https://files.example.com`, and a `.env.secrets` with each secret in `secrets.required` of `self-host/wrangler.jsonc` as `test`; delete them and `self-host/wrangler.deploy.jsonc` after. **(account)** steps need Workers Paid, `CLOUDFLARE_API_TOKEN` and Docker; report them not reached in cloud sessions.

Steps:

- **Missing `.env`.** `bun run deploy:self-host` exits 1 with "Missing apps/core-worker/self-host/.env. Copy self-host/example.env…".
- **Plan and flags.** `bun run deploy:self-host -- --dry-run --outdir <tmp> --containers-rollout=none` prints `wrangler deploy --config self-host/wrangler.deploy.jsonc --var …` with one `--var` per `.env` key and `--domain files.example.com`, and lists the bindings, including `BUCKET (teak-files)` and `AI_GATEWAY_ID ("default")`. `API_PUBLIC_HOST=example.com` plus `API_WORKOS_ISSUER=https://example.authkit.app` adds four `--route` flags; `TYPO=1` exits 1 with "Unknown keys in self-host/.env: TYPO"; `AI_GATEWAY_ID=my-gateway` gives `--var AI_GATEWAY_ID:my-gateway`.
- **Secrets.** Without `--with-secrets`: "Not uploading self-host/.env.secrets; pass --with-secrets to upload it." With it: `--secrets-file self-host/.env.secrets`; with no file, exit 1 "--with-secrets needs…".
- **Committed config untouched.** `git status --short --ignored self-host` shows `.env`, `.env.secrets`, `wrangler.deploy.jsonc` as `!!`; `git diff self-host/wrangler.jsonc` is empty.
- **Boot.** `bunx wrangler dev --config self-host/wrangler.jsonc --local --port 8799 --enable-containers=false --var FILES_PUBLIC_ORIGIN:http://localhost:8799`, plus `--var <NAME>:test` for each required secret and `--var` for each other required `.env` key. `curl localhost:8799/__health`: `{"ok":true}`. A signed `capabilities` op (`signFilesOpRequest` from `packages/files-protocol/src/signing.ts`, signed with `test`, sent to `http://localhost:8799`): 200 with `ai`, `vectors`, `workflows`, `onboardingFiles` true, 15 crons, `operations` equal to `FILES_NETWORK_OPS`. Wrong secret: 403 `AUTH_INVALID`; `fetch-link-page`: 400 `UNSUPPORTED`. Stop with `pkill -f "wrangler dev --config self-host"`.
- **Web telemetry, build.** In `apps/web`, `env -u POSTHOG_CLI_API_KEY VITE_PUBLIC_POSTHOG_PROJECT_TOKEN=phc_selfhosted_example TEAK_ANALYTICS_ENABLED=true bunx vite build`: `grep -rl phc_selfhosted_example dist/client` and `dist/server/index.js` match; without `TEAK_ANALYTICS_ENABLED` nothing in `dist` matches.
- **Web telemetry, runtime.** `resolvePostHogToken({ analyticsEnabled: "true", token: "phc_selfhosted_example" })` (`src/lib/analyticsGate.ts`) returns the token; `undefined`, `"false"` or `"1"` return `undefined`.
- **Own project for deletions.** `bun test packages/shared/__tests__/posthog.test.ts`: `posthogProjectId("12345")` is `12345`, unset is `660923`; `deleteAnalyticsPerson` (`apps/api-worker/src/background/purges.ts`) posts to `/api/projects/<that id>/persons/bulk_delete/`. `bun test scripts/repo/teak-posthog-token.test.ts` passes (Teak's token only in the production config, its types and `.agents/guides/analytics.md`).
- **Billing off (local stack).** First `/settings` lists "Plan" and "<n> of 200 cards", and `GET <apiOrigin>/v1/me` has `plan` `"free"`, `cardLimit` 200. Add `"BILLING_DISABLED": "true"` to `vars` in `.agents/.state/teak-api/dev/wrangler.json`: no "Plan" in nav or palette, badge "Pro", "<n> cards saved, with no limit.", `/settings/plan` lands on `/settings`, `/v1/me` has `plan` `"pro"`, `cardLimit` `null`. Remove the var after.
- **(account) First deploy.** After creating the guide's queues and Vectorize index, `bun run deploy:self-host -- --with-secrets` provisions the bucket and KV; a second deploy provisions nothing.
- **(account) Gateway.** Save a link on a deployment using this Worker: AI Gateway `default` lists requests for its tags and summary, with no prompt or reply body.

## Gotchas

- Without `--with-secrets` the first deploy fails: a Worker that doesn't exist can't take `wrangler secret put`.
- A gateway other than `default` must exist before the deploy.
