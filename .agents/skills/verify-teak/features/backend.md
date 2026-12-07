# Backend

The Core Worker's backend (`apps/core-worker/src/backend`) serves every account, on Teak and on the local stack: D1 `teak-global`, per-user UserVault Durable Objects, and the Core Worker's ops over its `CORE` self-binding. It answers at `/api` on the API host (`teakvault.com/api` in production).

## Sub-features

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

## How to get to it (user POV)

- Local: `urls.apiOrigin`, which is `http://localhost:<coreWorker port>/api` (`bun run --cwd packages/tests e2e:stack` for the E2E stack).
- Deployed: `https://teakvault.com/api`, the Core Worker Workers Builds deploys on pushes to `main`.

## Driving it with curl and scripts/api-key.ts

```bash
E=.agents/.state/verify/<run-id> && mkdir -p "$E"
API="$(jq -r .urls.apiOrigin .agents/.state/stack.json)"
bun .agents/skills/verify-teak/scripts/api-key.ts session   # a 15-minute AuthKit session token for the stack's account
TOKEN="$(jq -r .accessToken .agents/.state/verify/session.json)"
redact() { sed -E 's/"(workosUserId|sessionId)":"[^"]+"/"\1":"<redacted>"/g'; }
```

Local D1: `.agents/.state/core-worker/<dev|e2e>/state/v3/d1/miniflare-D1DatabaseObject/<hash>.sqlite`; vaults: `…/state/v3/do/teak-core-local-UserVault/` (owner in `__miniflare_do_name`). Read with `sqlite3 "file:<path>?immutable=1" "<sql>"`; it may miss the newest writes.

Steps:

- **Health.** `curl -sS -w '  [%{http_code}]\n' "$API/v1/healthz" | tee "$E/backend-healthz.txt"`: 200 with `global` and `vault` `{"ok":true,"migrations":<n>}` and `core` `{"ok":true}` (`"not bound"` without a Core Worker); a failure is 503 with `error` like `unreachable`.
- **Public health.** `curl -si "$API/healthz" | tee "$E/backend-public-healthz.txt"`: 200 `{"status":"ok","service":"teak-api","version":"v1"}` (the service name stays for clients that check it).
- **Session.** `curl -sS -w '  [%{http_code}]\n' -H "Authorization: Bearer $TOKEN" "$API/app/session" | redact | tee "$E/backend-session.txt"`: 200 `{"workosUserId","sessionId","emailVerified":true}`. No header, `Bearer aaa.bbb.ccc` or `Bearer ${TOKEN%?????}AAAAA`: 401 `UNAUTHENTICATED`.
- **Routes.** `curl -sS "$API/openapi.json" | jq -c '.paths|keys'` lists the `/v1` routes; `.servers` never names the internal origin. `$API/v1/nope`: 404 `NOT_FOUND`.
- **Web app and keys.** In the web app make a folder, rename a tag and mint a key: `grep -E "POST /app/[^ ]+ [0-9]{3}" .agents/.state/stack.log | tail` shows each 200; `curl -sS -H "Authorization: Bearer <the new key>" "$API/v1/folders"` lists the folder; revoked, it answers 401 `INVALID_API_KEY`.
- **Deployed.** **Health** and the 401 **Session** cases on `https://teakvault.com/api`.
- **New accounts and background work.** On the E2E stack, from `packages/tests`: `E2E_TELEMETRY_DISABLED=1 bunx e2e run src/journey/01-signup.e2e.ts src/journey/15-background-work.e2e.ts src/journey/16-email-in.e2e.ts` passes. `SELECT count(*) FROM users` in `teak-global` counts the new account; each vault (`sqlite3 "file:.agents/.state/core-worker/e2e/state/v3/do/teak-core-local-UserVault/<file>.sqlite?immutable=1" "SELECT kind,state,count(*) FROM workflow_dispatches GROUP BY 1,2; SELECT count(*), sum(hash IS NOT NULL) FROM card_embeddings;"`) shows every run `done` (an edit's older run `superseded`) and every embedding hashed.
- **Deletion.** Delete account: the key stops at once, the WorkOS user goes, the vault empties, the owner row keeps only ID and deletion date.
- **Backups.** `ADMIN="Authorization: Bearer teak-local-admin-token-0001"`, `U=<teakUserId>` (from `/v1/me`). `curl -sS -X POST "$API/internal/accounts/$U/backups" -H "$ADMIN"`: 201 with `key` and `rows`. Change a card's title via `/v1/cards/<id>`, then `curl -sS -X POST "$API/internal/accounts/$U/backups/restore" -H "$ADMIN" -H 'Content-Type: application/json' -d "{\"key\":\"<key>\"}"`: 200 (`embeddings.reembed` equal to the embedded cards) and the old title is back. `"key":"vaults/teak_other/x.ndjson.gz"` answers 409 `REFUSED`; `curl -sS "$API/internal/accounts/$U/bookmark?at=2020-01-01T00:00:00Z" -H "$ADMIN"` 400. `GET …/backups` lists it. Local PITR answers an all-zero bookmark.
- **Edge limits.** On the E2E stack, from `packages/tests`: `bunx e2e run src/journey/19-api-edge.e2e.ts` passes. By hand: send 130 `GET http://localhost:<coreWorker port>/api/v1/me` with a key from `scripts/api-key.ts mint`, in one loop: about 120 answer 200, the rest 429 `RATE_LIMITED` with `Retry-After` (60 from the edge, a few seconds from the vault bucket). Revoke the key: the next request is 401 `INVALID_API_KEY`.
- **Crons.** `curl -sS -X POST "http://localhost:<coreWorker port>/cdn-cgi/local/explorer/api/local/scheduled?worker=teak-core-local" -H 'content-type: application/json' -d '{"cron":"*/15 * * * *"}'`; at a quarter-hour with tasks, `sqlite3 "file:<the local D1 file>?immutable=1" "SELECT * FROM sweep_runs ORDER BY started_at DESC LIMIT 1"` shows `done` equal to `enqueued`.

## Gotchas

- The dev stack keeps D1 and vaults in `.agents/.state/core-worker/dev`; the E2E stack starts empty.
- `core` calls the Worker's own `/__health` over the `CORE` self-binding; a `core` 503 is in `.agents/.state/stack.log`.
- Tokens from another WorkOS environment answer 401.
- `/internal` takes the local admin token only on local stacks; deployed it answers 404 outside an owner's restore.
- A local restore's re-embeds fail without a Workers AI login; the restore still completes.
