# teak-api

teak-api (`apps/api-worker`) is Teak's backend: every account has been on it since December 2026, and it is the only backend of the local stack. `GET /v1/healthz` answers whether it and what it depends on work (D1 `teak-global` with its migrations applied, a UserVault Durable Object that wakes with its migrations applied, and the Core Worker over its service binding), and `GET /app/session` answers whose AuthKit session token a request carries.

## Sub-features

- `teak-api-healthz` answers 200 `{"service":"teak-api","ok":true,…}` with `global` and `vault` each `{"ok":true,"migrations":<n>}` (at least the migrations it ships) and `core` `{"ok":true}`, or `{"ok":null,"reason":"not bound"}` where no Core Worker runs beside it. A failed check answers 503 with `ok: false` and a short `error` (`unreachable`, `applied 0 of 1 migrations`, `answered 503`); the detail is in the Worker's log.
- `teak-api-public-healthz` answers the public API's `GET /healthz` as Convex does: 200 `{"status":"ok","service":"teak-api","version":"v1"}` with the API's CORS headers. The edge sends every API request to teak-api, so `teakvault.com/api/healthz` is answered here; through the edge it carries teak-api's `Cache-Control: private, no-store` (Convex's is `no-store`).
- `teak-api-session` answers 200 `{"workosUserId","sessionId","emailVerified"}` for a valid AuthKit session token of the run's WorkOS client, and 401 `{"code":"UNAUTHENTICATED",…}` without one, for a made-up bearer, or for a real token with its signature changed.
- `teak-api-local` runs in workerd per checkout as `teak-api-local`, under `bun run dev` and the E2E stack, with Core bound to the local Core Worker; `urls.apiOrigin` is its origin.
- `teak-api-web` (local stacks): the web app signs in and calls the app API on teak-api, so every screen of the web app reads and writes there; sign-in's `ensureUser` makes the account on teak-api.
- `teak-api-writes` serves every app API mutation, action and `/v1` write: folders, smart folders and rule runs with Undo, tag rename, merge and delete, highlights, language, Save by email's switch, API keys, Polar checkout and portal links, signed-in devices, connected apps, account deletion, uploads, imports, exports, link paste, link checks, saved PDFs, thumbnails and the search actions.
- `teak-api-keys` checks a `/v1` API key against its SHA-256 in D1 `api_keys`: a key minted in Settings works at once, and a revoked key or one D1 doesn't hold answers 401 `INVALID_API_KEY`. Keys minted on Convex before the move were copied, hashes included.
- `teak-api-deletion` runs Delete account in the account's vault on its alarm: the API key stops at once, the WorkOS user is gone within seconds, the vault is empty, and the owner row keeps only its ID and deletion date; stored objects, vectors and the PostHog person go out through the vault's outbox.
- `teak-api-background` (local stacks): a card saved on teak-api is processed by the Core Worker's Workflow calling back through teak-api's workflow gateway, so it gets its type, title, picture, AI tags and summary; its embedding lands in the ledger (`card_embeddings.hash` set, `due_at` cleared) within about 30 s; an edit supersedes the older run (`workflow_dispatches` row `done` with `superseded`); exports, imports, uploads and Save by email run the same way.
- `teak-api-new-accounts`: a new account is born on teak-api: sign-in answers `ensureUser` `ok` and adds its D1 `accounts` row with `backend` `cloudflare`, the vault's onboarding cards arrive within seconds (`getVaultSetup` answers `null`), and a saved note is processed, embedded (`card_embeddings.hash` set) and found by search. Convex answers a direct sign-in for that WorkOS user "Update Teak" and makes no account (Convex only; not on the local stack).
- `teak-api-mcp` serves `/mcp` and the OAuth discovery documents as Convex did, with API keys and WorkOS Connect tokens; through the edge, `POST /v1/oauth/disconnect` with a Connect token, even an expired one, answers 204 and its consent is revoked in D1.
- `teak-api-crons` (local stacks): the 15-minute Cron Trigger fans per-account sweeps out through the `teak-api-sweeps` queue and records each in D1 `sweep_runs` (`enqueued`, `done`, `failed`, `finished_at`).
- `teak-api-backups` writes each vault's nightly backup to R2 `teak-vault-backups` (`vaults/<teakUserId>/<time>-<random>.ndjson.gz`) from the 01:00 UTC sweep, and the operator routes behind `TEAK_API_ADMIN_TOKEN` list them (`GET /internal/accounts/<id>/backups`), take one now (`POST …/backups`, 201), restore one (`POST …/backups/restore` with `{"key"}`, 200 with `rows`, `skippedTables`, `droppedColumns`, `embeddings` and `undo`) and run point-in-time recovery (`GET …/bookmark?at=`, `POST …/restore`). A restore keeps the vault's `vault_meta`, sets every restored card to embed again and queues the vectors of cards it took away for deletion. Another account's key, a missing or cut-short backup, one from a newer vault, and an account being deleted answer 409 `REFUSED`; a time outside the last 30 days answers 400. Account deletion deletes the account's backups.
- `teak-api-polar` mirrors Polar's signed webhooks (`POST /polar/events`) into D1's billing tables; a forged signature answers 403, and without `POLAR_WEBHOOK_SECRET` the route answers 404.
- `teak-api-deployed` answers the same healthz on its workers.dev URL, with Core reached over the production service binding.

## How to get to it (user POV)

- Users reach it through the apps; developers call it with `curl`.
- Under `bun run dev --detach` or `bun run --cwd packages/tests e2e:stack`: `urls.apiOrigin` in `.agents/.state/stack.json` (`bun run dev --status` prints it). The Core Worker's edge proxy forwards to it at `http://localhost:<coreWorker port>/api`.
- Deployed: `https://teak-api.<account subdomain>.workers.dev` (Workers dashboard → teak-api → Domains). Workers Builds deploys it on every push to `main` that touches `apps/api-worker` or what it imports; the build log is under teak-api → Deployments.

## Driving it with curl and scripts/api-key.ts

Preconditions: one of the stacks above is running, and the run has an evidence folder.

```bash
E=.agents/.state/verify/<run-id> && mkdir -p "$E"
API="$(jq -r .urls.apiOrigin .agents/.state/stack.json)"
bun .agents/skills/verify-teak/scripts/api-key.ts session   # a 15-minute AuthKit session token for the stack's account
TOKEN="$(jq -r .accessToken .agents/.state/verify/session.json)"
redact() { sed -E 's/"(workosUserId|sessionId)":"[^"]+"/"\1":"<redacted>"/g'; }
```

The local D1 file is `.agents/.state/teak-api/<dev|e2e>/state/v3/d1/miniflare-D1DatabaseObject/<hash>.sqlite`, and each vault is a file in `…/state/v3/do/teak-api-local-UserVault/` (its owner is in `SELECT name FROM __miniflare_do_name`). workerd holds them open, so read them with `sqlite3 "file:<path>?immutable=1" "<sql>"`; `-readonly` can't open them.

Steps:

- **Health.** `curl -sS -w '  [%{http_code}]\n' "$API/v1/healthz" | tee "$E/teak-api-healthz.txt"` answers 200 with `global` and `vault` at the current migration counts and `core` `ok: true`.
- **Public health.** `curl -si "$API/healthz" | tee "$E/teak-api-public-healthz.txt"` answers 200 `{"status":"ok","service":"teak-api","version":"v1"}`. `curl -si "http://localhost:<coreWorker port>/api/healthz"` answers the same through the edge with `Cache-Control: private, no-store`, which shows teak-api answered.
- **Session.** `curl -sS -w '  [%{http_code}]\n' -H "Authorization: Bearer $TOKEN" "$API/app/session" | redact | tee "$E/teak-api-session.txt"` answers 200 with `emailVerified: true`. Without the header, with `Bearer aaa.bbb.ccc`, and with `Bearer ${TOKEN%?????}AAAAA` (signature changed), each answers 401 `UNAUTHENTICATED`; append each with `| tee -a "$E/teak-api-session.txt"`. Every answer carries `Cache-Control: private, no-store`.
- **Routes.** `curl -sS "$API/openapi.json" | jq -c '.paths|keys'` lists every `/v1` route, and through the edge (`http://localhost:<coreWorker port>/api/openapi.json`) `.servers` names only the public origins, never `teak-api.internal`; an unknown path such as `$API/v1/nope` answers 404 `{"code":"NOT_FOUND","error":"No such route"}`.
- **Web app.** On a local stack, sign in at `urls.appOrigin` and make a folder, rename a tag, turn on Save by email and mint an API key in Settings; `grep -E "POST /app/[^ ]+ [0-9]{3}" .agents/.state/stack.log | tail` shows each on teak-api with 200. `curl -sS -H "Authorization: Bearer <the new key>" "$API/v1/folders"` answers 200 with the folder.
- **Deployed.** With `API=https://teak-api.<subdomain>.workers.dev`, **Health** answers 200 with `core` `ok: true`. **Session** needs a production session token, so a deployed check stops at the 401 cases.

- **New accounts.** With the E2E stack up, `E2E_TELEMETRY_DISABLED=1 bunx e2e run src/journey/01-signup.e2e.ts src/journey/15-background-work.e2e.ts` (from `packages/tests`): every account they make is new, so it is born on teak-api, and all four tests pass. `SELECT backend FROM accounts` in the local D1 file answers `cloudflare` for each of them, and its vault (read as under **Background work**) shows `addOnboardingCards` `done` and every `card_embeddings` row hashed.
- **Background work.** On the E2E stack, `E2E_TELEMETRY_DISABLED=1 bunx e2e run src/journey/15-background-work.e2e.ts src/journey/16-email-in.e2e.ts` (from `packages/tests`) saves notes, edits one, exports, and mails a message with a PDF; all pass. Then read the account's vault: `sqlite3 "file:.agents/.state/teak-api/e2e/state/v3/do/teak-api-local-UserVault/<file>.sqlite?immutable=1" "SELECT kind,state,count(*) FROM workflow_dispatches GROUP BY 1,2; SELECT count(*), sum(hash IS NOT NULL) FROM card_embeddings;"` shows every run `done` and every ledger row hashed.
- **Backups.** On a local stack, with `ADMIN="Authorization: Bearer teak-api-local-admin-token-0001"` and `U=<the stack account's teakUserId>` (from `api-key.ts`'s session or `/v1/me`): `curl -sS -X POST "$API/internal/accounts/$U/backups" -H "$ADMIN"` answers 201 with `key` and `rows`. Note a card's title, change it through `/v1/cards/<id>`, then `curl -sS -X POST "$API/internal/accounts/$U/backups/restore" -H "$ADMIN" -H 'Content-Type: application/json' -d "{\"key\":\"<key>\"}"` answers 200, `embeddings.reembed` equal to the vault's embedded cards, and the card has its old title again. The same restore with `"key":"vaults/teak_other/x.ndjson.gz"` answers 409, and `curl -sS "$API/internal/accounts/$U/bookmark?at=2020-01-01T00:00:00Z" -H "$ADMIN"` answers 400. `GET …/backups` lists the backup. Local PITR answers an all-zero bookmark and restores nothing.
- **Crons.** On a local stack, `curl -sS "$API/__scheduled?cron=*/15+*+*+*+*"` (wrangler's test route) runs one tick; at a quarter-hour that has per-account tasks, `sqlite3 "file:<the local D1 file>?immutable=1" "SELECT * FROM sweep_runs ORDER BY started_at DESC LIMIT 1"` shows a run with `done` equal to `enqueued`.

## Gotchas

- `bun run dev` wipes nothing: its local D1 and vaults persist in `.agents/.state/teak-api/dev`. The E2E stack starts teak-api empty each time (`.agents/.state/teak-api/e2e`).
- Both stacks and their Core Worker share a per-checkout Wrangler registry (`.agents/.state/wrangler-registry`), so `core` only reaches this checkout's Core Worker. A `core` 503 there means the Core Worker isn't up yet or crashed; read `.agents/.state/stack.log`.
- A token from another WorkOS environment (staging or production against the stack's emulator) answers 401: teak-api trusts only the issuer of its own client.
- The healthz vault is a probe named `__healthz__`, never a real user's.
- `/internal` takes the local admin token `teak-api-local-admin-token-0001` on local stacks only; deployed teak-api has an admin token only while an owner restores a backup, and otherwise its `/internal` routes answer 404.
- Restoring a vault re-embeds every card, which calls Workers AI once per card; on a local stack without a Workers AI login those calls fail and back off, which doesn't affect the restore.
- An `immutable=1` read is a snapshot of the file and can miss the newest writes; read through the API when it matters.
