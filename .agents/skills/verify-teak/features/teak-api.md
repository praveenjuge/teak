# teak-api

teak-api (`apps/api-worker`) is Teak's backend for every account and the local stack's only backend: D1 `teak-global`, per-user UserVault Durable Objects, and the Core Worker over a service binding.

## Sub-features

- `teak-api-healthz`: `/v1/healthz` checks D1, a probe vault (`__healthz__`) and Core.
- `teak-api-public-healthz`: public `GET /healthz`, also through the edge.
- `teak-api-session`: `/app/session` names an AuthKit token's user.
- `teak-api-local`: one per checkout in workerd, at `urls.apiOrigin`.
- `teak-api-web`: every web screen goes through its app API; `ensureUser` makes accounts.
- `teak-api-writes`: every app API mutation, action and `/v1` write.
- `teak-api-keys`: `/v1` keys checked by SHA-256 in D1 `api_keys`.
- `teak-api-deletion`: Delete account empties the vault and removes the WorkOS user, objects, vectors and PostHog person.
- `teak-api-background`: Core Worker Workflows process saves through teak-api's gateway, then embed.
- `teak-api-new-accounts`: D1 row, onboarding cards, working search.
- `teak-api-mcp`: `/mcp`, OAuth discovery, `POST /v1/oauth/disconnect`.
- `teak-api-edge-identity`: the edge proxy learns a key's or WorkOS token's owner from teak-api's `EdgeRouter.identity` (read-only, D1), charges that owner's limit (120 a minute, then 429 `RATE_LIMITED`), and caches `key:<sha256>` in `EDGE_IDENTITY` KV for five minutes. It makes no `/edge/v1/identity` call (Convex's, kept for self-host).
- `teak-api-crons`: 15-minute sweeps via `teak-api-sweeps` into D1 `sweep_runs`.
- `teak-api-backups`: nightly backups to R2 `teak-vault-backups`, with operator restore routes.
- `teak-api-polar`: Polar webhooks at `POST /polar/events`; forged 403, no `POLAR_WEBHOOK_SECRET` 404.
- `teak-api-deployed`: the same healthz on workers.dev.

## How to get to it (user POV)

- Local: `urls.apiOrigin`, or through the edge at `http://localhost:<coreWorker port>/api` (`bun run --cwd packages/tests e2e:stack` for the E2E stack).
- Deployed: `https://teak-api.<account subdomain>.workers.dev`, built by Workers Builds on pushes to `main`.

## Driving it with curl and scripts/api-key.ts

```bash
E=.agents/.state/verify/<run-id> && mkdir -p "$E"
API="$(jq -r .urls.apiOrigin .agents/.state/stack.json)"
bun .agents/skills/verify-teak/scripts/api-key.ts session   # a 15-minute AuthKit session token for the stack's account
TOKEN="$(jq -r .accessToken .agents/.state/verify/session.json)"
redact() { sed -E 's/"(workosUserId|sessionId)":"[^"]+"/"\1":"<redacted>"/g'; }
```

Local D1: `.agents/.state/teak-api/<dev|e2e>/state/v3/d1/miniflare-D1DatabaseObject/<hash>.sqlite`; vaults: `…/state/v3/do/teak-api-local-UserVault/` (owner in `__miniflare_do_name`). Read with `sqlite3 "file:<path>?immutable=1" "<sql>"`; it may miss the newest writes.

Steps:

- **Health.** `curl -sS -w '  [%{http_code}]\n' "$API/v1/healthz" | tee "$E/teak-api-healthz.txt"`: 200 with `global` and `vault` `{"ok":true,"migrations":<n>}` and `core` `{"ok":true}` (`"not bound"` without a Core Worker); a failure is 503 with `error` like `unreachable`.
- **Public health.** `curl -si "$API/healthz" | tee "$E/teak-api-public-healthz.txt"`: 200 `{"status":"ok","service":"teak-api","version":"v1"}`; through the edge (`/api/healthz`) with `Cache-Control: private, no-store`.
- **Session.** `curl -sS -w '  [%{http_code}]\n' -H "Authorization: Bearer $TOKEN" "$API/app/session" | redact | tee "$E/teak-api-session.txt"`: 200 `{"workosUserId","sessionId","emailVerified":true}`. No header, `Bearer aaa.bbb.ccc` or `Bearer ${TOKEN%?????}AAAAA`: 401 `UNAUTHENTICATED`.
- **Routes.** `curl -sS "$API/openapi.json" | jq -c '.paths|keys'` lists the `/v1` routes; through the edge `.servers` never names `teak-api.internal`. `$API/v1/nope`: 404 `NOT_FOUND`.
- **Web app and keys.** In the web app make a folder, rename a tag and mint a key: `grep -E "POST /app/[^ ]+ [0-9]{3}" .agents/.state/stack.log | tail` shows each 200; `curl -sS -H "Authorization: Bearer <the new key>" "$API/v1/folders"` lists the folder; revoked, it answers 401 `INVALID_API_KEY`.
- **Deployed.** **Health** and the 401 **Session** cases on the workers.dev URL.
- **New accounts and background work.** On the E2E stack, from `packages/tests`: `E2E_TELEMETRY_DISABLED=1 bunx e2e run src/journey/01-signup.e2e.ts src/journey/15-background-work.e2e.ts src/journey/16-email-in.e2e.ts` passes. `SELECT backend FROM accounts` answers `cloudflare`; each vault (`sqlite3 "file:.agents/.state/teak-api/e2e/state/v3/do/teak-api-local-UserVault/<file>.sqlite?immutable=1" "SELECT kind,state,count(*) FROM workflow_dispatches GROUP BY 1,2; SELECT count(*), sum(hash IS NOT NULL) FROM card_embeddings;"`) shows every run `done` (an edit's older run `superseded`) and every embedding hashed.
- **Deletion.** Delete account: the key stops at once, the WorkOS user goes, the vault empties, the owner row keeps only ID and deletion date.
- **Backups.** `ADMIN="Authorization: Bearer teak-api-local-admin-token-0001"`, `U=<teakUserId>` (from `/v1/me`). `curl -sS -X POST "$API/internal/accounts/$U/backups" -H "$ADMIN"`: 201 with `key` and `rows`. Change a card's title via `/v1/cards/<id>`, then `curl -sS -X POST "$API/internal/accounts/$U/backups/restore" -H "$ADMIN" -H 'Content-Type: application/json' -d "{\"key\":\"<key>\"}"`: 200 (`embeddings.reembed` equal to the embedded cards) and the old title is back. `"key":"vaults/teak_other/x.ndjson.gz"` answers 409 `REFUSED`; `curl -sS "$API/internal/accounts/$U/bookmark?at=2020-01-01T00:00:00Z" -H "$ADMIN"` 400. `GET …/backups` lists it. Local PITR answers an all-zero bookmark.
- **Edge identity.** On a local stack, send 130 `GET http://localhost:<coreWorker port>/api/v1/me` with a key from `scripts/api-key.ts mint`, in one loop: 120 answer 200, the rest 429 `RATE_LIMITED` with `Retry-After: 60`. The local `EDGE_IDENTITY` KV (under `.agents/.state/core-worker/dev/state/v3/kv/`) holds `key:<sha256 of the key>` with the Teak user ID `/v1/me` names, and `.agents/.state/stack.log` has no `POST /edge/v1/identity`.
- **Crons.** `curl -sS "$API/__scheduled?cron=*/15+*+*+*+*"`; at a quarter-hour with tasks, `sqlite3 "file:<the local D1 file>?immutable=1" "SELECT * FROM sweep_runs ORDER BY started_at DESC LIMIT 1"` shows `done` equal to `enqueued`.

## Gotchas

- The dev stack keeps D1 and vaults in `.agents/.state/teak-api/dev`; the E2E stack starts empty.
- `core` reaches only this checkout's Core Worker (`.agents/.state/wrangler-registry`); a `core` 503 means it isn't up: read `.agents/.state/stack.log`.
- Tokens from another WorkOS environment answer 401.
- `/internal` takes the local admin token only on local stacks; deployed it answers 404 outside an owner's restore.
- A local restore's re-embeds fail without a Workers AI login; the restore still completes.
