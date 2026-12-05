# teak-api

teak-api (`apps/api-worker`) is the Cloudflare Worker Teak's backend is moving to. It runs dark: no user traffic reaches it until an account moves off Convex. `GET /v1/healthz` answers whether it and what it depends on work (D1 `teak-global` with its migrations applied, a UserVault Durable Object that wakes with its migrations applied, and the Core Worker over its service binding), and `GET /app/session` answers whose AuthKit session token a request carries.

## Sub-features

- `teak-api-healthz` answers 200 `{"service":"teak-api","ok":true,…}` with `global` and `vault` each `{"ok":true,"migrations":<n>}` (at least the migrations it ships) and `core` `{"ok":true}`, or `{"ok":null,"reason":"not bound"}` where no Core Worker runs beside it. A failed check answers 503 with `ok: false` and a short `error` (`unreachable`, `applied 0 of 1 migrations`, `answered 503`); the detail is in the Worker's log.
- `teak-api-session` answers 200 `{"workosUserId","sessionId","emailVerified"}` for a valid AuthKit session token of the run's WorkOS client, and 401 `{"code":"UNAUTHENTICATED",…}` without one, for a made-up bearer, or for a real token with its signature changed.
- `teak-api-local` runs in workerd per checkout: beside the web app under `bun run dev` (Core unbound), and in the local stack with `--teak-api` (Core bound to the local Core Worker, `urls.apiOrigin` pointing at teak-api).
- `teak-api-copy` copies one account from Convex (`POST /internal/accounts/<teakUserId>/copy`, behind `TEAK_API_ADMIN_TOKEN`) into its vault and D1 and answers a check per Convex table: `source` and `target` counts and SHA-256 digests, rows `written` and `removed`, rows that `failed` and why, and whether the vault's FTS5 indexes match (`searchIndexes: null`). A second run with nothing new writes 0 rows. Without the token it answers 404, with a wrong one 401, without a Convex deployment to read 503.
- `teak-api-web` (teak-api stack only): the web app signs in and calls the app API on teak-api, so every screen of the web app reads and writes there; sign-in's `ensureUser` links the account on Convex and teak-api copies it the first time it sees it. `bun run dev` and the default E2E stack stay on Convex.
- `teak-api-writes` (where `TEAK_API_SERVES_WRITES` is on: local stacks only) serves every app API mutation, action and `/v1` write (on the deployed Worker every write answers 501 `NOT_SERVED`): folders, smart folders and rule runs with Undo, tag rename, merge and delete, highlights, language, Save by email's switch, API keys, Polar checkout and portal links, signed-in devices, connected apps, account deletion, uploads, imports, exports, link paste, link checks, saved PDFs, thumbnails and the search actions.
- `teak-api-keys` checks a `/v1` API key against its SHA-256 in D1 `api_keys`: a key minted in Settings works at once, and a revoked one answers 401 `INVALID_API_KEY` without asking Convex. The account copy carries keys minted on Convex, hashes included.
- `teak-api-deletion` runs Delete account in the account's vault on its alarm: the API key stops at once, the WorkOS user is gone within seconds, the vault is empty, and the owner row keeps only its ID and deletion date; stored objects, vectors and the PostHog person go out through the vault's outbox.
- `teak-api-background` (local stacks): a card saved on teak-api is processed by the Core Worker's Workflow calling back through teak-api's workflow gateway, so it gets its type, title, picture, AI tags and summary; its embedding lands in the ledger (`card_embeddings.hash` set, `due_at` cleared) within about 30 s; an edit supersedes the older run (`workflow_dispatches` row `done` with `superseded`); exports, imports, uploads and Save by email run the same way.
- `teak-api-router` (routed stack): D1 `accounts` says which backend serves each account; writes and background work run on teak-api only for an account whose row says `cloudflare`, every other account's writes answer 501. Through the edge (`urls.apiOrigin`), an account on Convex is answered by Convex, a `moving` account's requests answer 503 with `Retry-After: 5`, and a `cloudflare` account's app, `/v1` (`POST /v1/oauth/disconnect` included: a Connect token, even an expired one, answers 204 and its consent is revoked in D1), MCP and Save by email requests go to teak-api.
- `teak-api-move` (routed stack): `bun scripts/dev/move-account.ts move <teakUserId>` moves one account: steps `precopy`, `check_jobs`, `mark_moving`, `settle`, `check_storage`, `fence_convex`, `copy` (until a pass writes nothing), `check_jobs`, `take_vault`, `commit`, `settle`, `audit`, `convex_marker`, `restart_cards`, outcome `moved`; while `status` says `moving`, API-key reads and writes through the edge answer 503 with `Retry-After: 5` (unless the edge cached the key's route in the last 15 seconds), and once `fence_convex` ran, calls straight to Convex answer "Update Teak" or 403; `status <teakUserId>` prints the row and each run's steps. Afterwards the web app, CLI and MCP keep working through the edge on teak-api, and the account's old-build Convex calls answer "Update Teak". An export, import or link paste still running on Convex stops the move (`check_jobs` failed; move again once it finishes). A failed check takes Convex's marker back, rolls the row back to `convex` and has Convex restart the cards left unfinished (`rollback` detail `restarted`).
- `teak-api-mcp` serves `/mcp` and the OAuth discovery documents as Convex does, with API keys and WorkOS Connect tokens.
- `teak-api-crons` (local stacks): the 15-minute Cron Trigger fans per-account sweeps out through the `teak-api-sweeps` queue and records each in D1 `sweep_runs` (`enqueued`, `done`, `failed`, `finished_at`).
- `teak-api-polar` mirrors Polar's signed webhooks (`POST /polar/events`) into D1's billing tables; a forged signature answers 403, and without `POLAR_WEBHOOK_SECRET` the route answers 404.
- `teak-api-deployed` answers the same healthz on its workers.dev URL, with Core reached over the production service binding.

## How to get to it (user POV)

- No user reaches it yet. Developers call it with `curl`.
- Under `bun run dev --detach`: `urls.teakApiOrigin` in `.agents/.state/stack.json`; the start-up notes say "teak-api answers at …".
- Routed (as production will run it): `bun run --cwd packages/tests e2e:stack --routed`; `urls.apiOrigin` is the local edge proxy and `urls.teakApiOrigin` teak-api itself.
- On the local stack: `bun run dev --local --teak-api --detach`; `bun run dev --status` says "The API backend is teak-api at …", and `urls.apiOrigin` and `urls.teakApiOrigin` are both its origin.
- Deployed: `https://teak-api.<account subdomain>.workers.dev` (Workers dashboard → teak-api → Domains). Workers Builds deploys it on every push to `main` that touches `apps/api-worker` or what it imports; the build log is under teak-api → Deployments.

## Driving it with curl and scripts/api-key.ts

Preconditions: one of the stacks above is running, and the run has an evidence folder.

```bash
E=.agents/.state/verify/<run-id> && mkdir -p "$E"
API="$(jq -r .urls.teakApiOrigin .agents/.state/stack.json)"
bun .agents/skills/verify-teak/scripts/api-key.ts session   # a 15-minute AuthKit session token for the stack's account
TOKEN="$(jq -r .accessToken .agents/.state/verify/session.json)"
redact() { sed -E 's/"(workosUserId|sessionId)":"[^"]+"/"\1":"<redacted>"/g'; }
```

Steps:

- **Health.** `curl -sS -w '  [%{http_code}]\n' "$API/v1/healthz" | tee "$E/teak-api-healthz.txt"` answers 200 with `global` and `vault` at `migrations: 1` (or the current count) and `core` `ok: true` on the local stack, `ok: null` under `bun run dev`.
- **Session.** `curl -sS -w '  [%{http_code}]\n' -H "Authorization: Bearer $TOKEN" "$API/app/session" | redact | tee "$E/teak-api-session.txt"` answers 200 with `emailVerified: true`. Without the header, with `Bearer aaa.bbb.ccc`, and with `Bearer ${TOKEN%?????}AAAAA` (signature changed), each answers 401 `UNAUTHENTICATED`; append each with `| tee -a "$E/teak-api-session.txt"`. Every answer carries `Cache-Control: private, no-store`.
- **Routes.** `curl -sS "$API/v1/openapi.json" | jq -c '.paths|keys'` lists every route; an unknown path such as `$API/v1/cards` answers 404 `NOT_FOUND` until a later phase adds it.
- **Account copy.** On the local stack, take the seeded account's Teak user ID (`bunx convex data users` in `packages/convex` lists it), then `bun scripts/dev/copy-account.ts <teakUserId> | tee "$E/teak-api-copy.txt"`: every table reads `same` with 0 failed, the last line says "No differences; search indexes match", and a second run shows 0 written and 0 removed. Seed more tables first with `bunx convex run devSeed:seedScenario '{"workosUserId":"<id>","scenario":"<name>"}'` (`card-links`, `highlights-mix`, `email-in`, `folder-rules`...). Beside the shared deployment, put its `WORKFLOW_RPC_SECRET` (`bunx convex env get WORKFLOW_RPC_SECRET`) in `.agents/.state/teak-api/dev/.dev.vars` first and restart the stack. `curl -X POST "$API/internal/accounts/<id>/copy"` without the token answers 401.
- **Web app.** On the teak-api stack (`bun run --cwd packages/tests e2e:stack --teak-api`), sign in at `urls.appOrigin` and make a folder, rename a tag, turn on Save by email and mint an API key in Settings; `grep -E "POST /app/[^ ]+ [0-9]{3}" .agents/.state/stack.log | tail` shows each on teak-api with 200. `curl -sS -H "Authorization: Bearer <the new key>" "$API/v1/folders"` answers 200 with the folder.
- **Writes off.** On the deployed Worker, `curl -sS -X POST "$API/app/folders/createFolder" -H 'Content-Type: application/json' -d '{"name":"x"}'` answers 501 `NOT_SERVED`, and `curl -sS -X POST "$API/polar/events"` answers 501.
- **Parity.** With the teak-api stack up, `bun scripts/dev/compare-writes.ts --json "$E/compare-writes.json"` runs every write of the scenario (cards, folders, rule runs, tags, highlights, settings, API keys) on both backends and compares each vault and D1 table; it ends "0 answered differently; … 0 differ" (it stops the Core Worker: restart the stack after).
- **Deployed.** With `API=https://teak-api.<subdomain>.workers.dev`, **Health** answers 200 with `core` `ok: true`. **Session** needs a production session token, so a deployed check stops at the 401 cases.

- **Background work.** On the teak-api stack, `E2E_TELEMETRY_DISABLED=1 bunx e2e run src/journey/15-background-work.e2e.ts src/journey/16-email-in.e2e.ts` (from `packages/tests`) saves notes, edits one, exports, and mails a message with a PDF; all pass. Then read the account's vault: `sqlite3 -readonly .agents/.state/teak-api/e2e/state/v3/do/teak-api-e2e-UserVault/<file>.sqlite "SELECT kind,state,count(*) FROM workflow_dispatches GROUP BY 1,2; SELECT count(*), sum(hash IS NOT NULL) FROM card_embeddings;"` shows every run `done` and every ledger row hashed.
- **Crons.** On the teak-api stack, `curl -sS "http://127.0.0.1:<teakApi port>/__scheduled?cron=*/15+*+*+*+*"` (wrangler's test route) runs one tick; at a quarter-hour that has per-account tasks, `sqlite3 -readonly <the local D1 file> "SELECT * FROM sweep_runs ORDER BY started_at DESC LIMIT 1"` shows a run with `done` equal to `enqueued`.

## Gotchas

- `bun run dev` wipes nothing: its local D1 and vaults persist in `.agents/.state/teak-api/dev`. The local stack starts teak-api empty each time (`.agents/.state/teak-api/e2e`).
- The local stack and its Core Worker share a per-checkout Wrangler registry (`.agents/.state/wrangler-registry`), so `core` only reaches this checkout's Core Worker. A `core` 503 there means the Core Worker isn't up yet or crashed; read `.agents/.state/stack.log`.
- A token from another WorkOS environment (staging against the local stack's emulator, or the reverse) answers 401: teak-api trusts only the issuer of its own client.
- The healthz vault is a probe named `__healthz__`, never a real user's.
- A copy only reads Convex. While the account is in use (or right after seeding, while embeddings, tag renames and rule runs finish), a table Convex changed during the run can differ; run it again once it settles. Deployed teak-api has no admin token or Convex secret yet, so its copy route answers 404.
