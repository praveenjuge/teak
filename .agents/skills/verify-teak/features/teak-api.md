# teak-api

teak-api (`apps/api-worker`) is the Cloudflare Worker Teak's backend is moving to, and the only backend of the local stack. `GET /v1/healthz` answers whether it and what it depends on work (D1 `teak-global` with its migrations applied, a UserVault Durable Object that wakes with its migrations applied, and the Core Worker over its service binding), and `GET /app/session` answers whose AuthKit session token a request carries.

## Sub-features

- `teak-api-healthz` answers 200 `{"service":"teak-api","ok":true,…}` with `global` and `vault` each `{"ok":true,"migrations":<n>}` (at least the migrations it ships) and `core` `{"ok":true}`, or `{"ok":null,"reason":"not bound"}` where no Core Worker runs beside it. A failed check answers 503 with `ok: false` and a short `error` (`unreachable`, `applied 0 of 1 migrations`, `answered 503`); the detail is in the Worker's log.
- `teak-api-public-healthz` answers the public API's `GET /healthz` as Convex does: 200 `{"status":"ok","service":"teak-api","version":"v1"}` with the API's CORS headers. Since phase 15 the edge sends a request that names no account to teak-api, so `teakvault.com/api/healthz` is answered here; through the edge it carries teak-api's `Cache-Control: private, no-store` (Convex's is `no-store`).
- `teak-api-session` answers 200 `{"workosUserId","sessionId","emailVerified"}` for a valid AuthKit session token of the run's WorkOS client, and 401 `{"code":"UNAUTHENTICATED",…}` without one, for a made-up bearer, or for a real token with its signature changed.
- `teak-api-local` runs in workerd per checkout as `teak-api-local`, under `bun run dev` and the E2E stack, with Core bound to the local Core Worker; `urls.apiOrigin` is its origin.
- `teak-api-copy` copies one account from Convex (`POST /internal/accounts/<teakUserId>/copy`, behind `TEAK_API_ADMIN_TOKEN`) into its vault and D1 and answers a check per Convex table: `source` and `target` counts and SHA-256 digests, rows `written` and `removed`, rows that `failed` and why, and whether the vault's FTS5 indexes match (`searchIndexes: null`). A second run with nothing new writes 0 rows. Without the token it answers 404, with a wrong one 401, without a Convex deployment to read 503. The local stack has no Convex, so there it always answers 503.
- `teak-api-web` (local stacks): the web app signs in and calls the app API on teak-api, so every screen of the web app reads and writes there; sign-in's `ensureUser` makes the account on teak-api.
- `teak-api-writes` (where `TEAK_API_SERVES_WRITES` is on: local stacks only) serves every app API mutation, action and `/v1` write (on the deployed Worker, writes for an account whose routing row says `convex` answer 501 `NOT_SERVED`; accounts born or moved there are served): folders, smart folders and rule runs with Undo, tag rename, merge and delete, highlights, language, Save by email's switch, API keys, Polar checkout and portal links, signed-in devices, connected apps, account deletion, uploads, imports, exports, link paste, link checks, saved PDFs, thumbnails and the search actions.
- `teak-api-keys` checks a `/v1` API key against its SHA-256 in D1 `api_keys`: a key minted in Settings works at once, and a revoked one answers 401 `INVALID_API_KEY` without asking Convex. The account copy carries keys minted on Convex, hashes included.
- `teak-api-deletion` runs Delete account in the account's vault on its alarm: the API key stops at once, the WorkOS user is gone within seconds, the vault is empty, and the owner row keeps only its ID and deletion date; stored objects, vectors and the PostHog person go out through the vault's outbox.
- `teak-api-background` (local stacks): a card saved on teak-api is processed by the Core Worker's Workflow calling back through teak-api's workflow gateway, so it gets its type, title, picture, AI tags and summary; its embedding lands in the ledger (`card_embeddings.hash` set, `due_at` cleared) within about 30 s; an edit supersedes the older run (`workflow_dispatches` row `done` with `superseded`); exports, imports, uploads and Save by email run the same way.
- `teak-api-router` (deployed only): D1 `accounts` says which backend serves each account; writes and background work run on teak-api only for an account whose row says `cloudflare`, every other account's writes answer 501. Through the edge, an account on Convex is answered by Convex, a `moving` account's requests answer 503 with `Retry-After: 5`, and a `cloudflare` account's app, `/v1` (`POST /v1/oauth/disconnect` included: a Connect token, even an expired one, answers 204 and its consent is revoked in D1), MCP and Save by email requests go to teak-api. On the local stack every account is `cloudflare`, so only that last case is reachable there.
- `teak-api-new-accounts` (local stacks, and production since phase 15): an account the routing table doesn't know is born on teak-api (`NEW_ACCOUNT_BACKEND=cloudflare` in `wrangler.jsonc`): sign-in answers `ensureUser` `ok`, `move-account.ts status <teakUserId>` says `backend: cloudflare`, the vault's onboarding cards arrive within seconds (`getVaultSetup` answers `null`), and a saved note is processed, embedded (`card_embeddings.hash` set) and found by search. Convex answers a direct sign-in for that WorkOS user "Update Teak" and makes no account (Convex only; not on the local stack).
- `teak-api-move` (deployed only; it needs Convex): `bun scripts/dev/move-account.ts move <teakUserId>` moves one account: steps `precopy`, `check_jobs`, `mark_moving`, `settle`, `check_storage`, `fence_convex`, `copy` (until a pass writes nothing), `check_jobs`, `take_vault`, `commit`, `settle`, `audit`, `convex_marker`, `restart_cards`, outcome `moved`; while `status` says `moving`, API-key reads and writes through the edge answer 503 with `Retry-After: 5` (unless the edge cached the key's route in the last 15 seconds), and once `fence_convex` ran, calls straight to Convex answer "Update Teak" or 403; `status <teakUserId>` prints the row and each run's steps. Afterwards the web app, CLI and MCP keep working through the edge on teak-api, and the account's old-build Convex calls answer "Update Teak". An export, import or link paste still running on Convex stops the move (`check_jobs` failed; move again once it finishes). A failed check takes Convex's marker back, rolls the row back to `convex` and has Convex restart the cards left unfinished (`rollback` detail `restarted`).
- `teak-api-mcp` serves `/mcp` and the OAuth discovery documents as Convex does, with API keys and WorkOS Connect tokens.
- `teak-api-crons` (local stacks): the 15-minute Cron Trigger fans per-account sweeps out through the `teak-api-sweeps` queue and records each in D1 `sweep_runs` (`enqueued`, `done`, `failed`, `finished_at`).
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
- **Routes.** `curl -sS "$API/openapi.json" | jq -c '.paths|keys'` lists every `/v1` route; an unknown path such as `$API/v1/nope` answers 404 `{"code":"NOT_FOUND","error":"No such route"}`.
- **Account copy.** On a local stack, `curl -sS -X POST "$API/internal/accounts/<teakUserId>/copy" -H "Authorization: Bearer teak-api-local-admin-token-0001"` answers 503 `UNAVAILABLE` "No Convex deployment to copy from"; without the header, 401. A real copy needs a teak-api with a Convex deployment to read, which no local stack has.
- **Web app.** On a local stack, sign in at `urls.appOrigin` and make a folder, rename a tag, turn on Save by email and mint an API key in Settings; `grep -E "POST /app/[^ ]+ [0-9]{3}" .agents/.state/stack.log | tail` shows each on teak-api with 200. `curl -sS -H "Authorization: Bearer <the new key>" "$API/v1/folders"` answers 200 with the folder.
- **Writes off.** On the deployed Worker, `curl -sS -X POST "$API/app/folders/createFolder" -H 'Content-Type: application/json' -d '{"name":"x"}'` answers 501 `NOT_SERVED`, and `curl -sS -X POST "$API/polar/events"` answers 501.
- **Deployed.** With `API=https://teak-api.<subdomain>.workers.dev`, **Health** answers 200 with `core` `ok: true`. **Session** needs a production session token, so a deployed check stops at the 401 cases.

- **New accounts.** With the E2E stack up, `E2E_TELEMETRY_DISABLED=1 bunx e2e run src/journey/01-signup.e2e.ts src/journey/15-background-work.e2e.ts` (from `packages/tests`): every account they make is new, so it is born on teak-api, and all four tests pass. `bun scripts/dev/move-account.ts status <teakUserId>` for one of them prints `backend: cloudflare`, and its vault (read as under **Background work**) shows `addOnboardingCards` `done` and every `card_embeddings` row hashed.
- **Background work.** On the E2E stack, `E2E_TELEMETRY_DISABLED=1 bunx e2e run src/journey/15-background-work.e2e.ts src/journey/16-email-in.e2e.ts` (from `packages/tests`) saves notes, edits one, exports, and mails a message with a PDF; all pass. Then read the account's vault: `sqlite3 "file:.agents/.state/teak-api/e2e/state/v3/do/teak-api-local-UserVault/<file>.sqlite?immutable=1" "SELECT kind,state,count(*) FROM workflow_dispatches GROUP BY 1,2; SELECT count(*), sum(hash IS NOT NULL) FROM card_embeddings;"` shows every run `done` and every ledger row hashed.
- **Crons.** On a local stack, `curl -sS "$API/__scheduled?cron=*/15+*+*+*+*"` (wrangler's test route) runs one tick; at a quarter-hour that has per-account tasks, `sqlite3 "file:<the local D1 file>?immutable=1" "SELECT * FROM sweep_runs ORDER BY started_at DESC LIMIT 1"` shows a run with `done` equal to `enqueued`.

## Gotchas

- `bun run dev` wipes nothing: its local D1 and vaults persist in `.agents/.state/teak-api/dev`. The E2E stack starts teak-api empty each time (`.agents/.state/teak-api/e2e`).
- Both stacks and their Core Worker share a per-checkout Wrangler registry (`.agents/.state/wrangler-registry`), so `core` only reaches this checkout's Core Worker. A `core` 503 there means the Core Worker isn't up yet or crashed; read `.agents/.state/stack.log`.
- A token from another WorkOS environment (staging or production against the stack's emulator) answers 401: teak-api trusts only the issuer of its own client.
- The healthz vault is a probe named `__healthz__`, never a real user's.
- `/internal` takes the local admin token `teak-api-local-admin-token-0001` on local stacks only; deployed teak-api has no admin token or Convex secret yet, so its copy route answers 404.
- An `immutable=1` read is a snapshot of the file and can miss the newest writes; read through the API when it matters.
