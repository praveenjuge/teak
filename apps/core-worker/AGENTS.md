# Backend (Core Worker)

One Cloudflare Worker, `teak-backend`, serves the public API and MCP, keeps every account, processes cards, and handles files and email. Paths here are relative to `apps/core-worker`.

While you work, run `bun run check:backend` from the repo root. It checks types and lint, and runs the tests your change reaches. Before a push, run `bun run verify`.

## Where things are

| Path | What it holds |
| --- | --- |
| `src/index.ts` | The Worker's entry: routes each request, queue message, cron and email |
| `src/edge/` | The proxy in front of `/api` and `/mcp`, with the coarse rate limits |
| `src/backend/app.ts` | The backend's routes |
| `src/backend/<domain>/` | `cards`, `search`, `folders`, `tags`, `highlights`, `account`, `jobs`, `uploads`: usually reads in `v1Reads.ts` and writes in `v1Writes.ts`, with tests beside them. Cards' are in `src/backend/cards/v1/` |
| `src/backend/reads/`, `src/backend/writes/` | What every domain shares: the `/v1` route, contexts, transactions, the outbox |
| `src/backend/vault/`, `src/backend/global/` | The two databases: one vault (a SQLite Durable Object) per account, and D1 for what crosses accounts |
| `src/backend/background/` | The vault's alarm, its outbox, sweeps and crons |
| `src/workflows/` | Long jobs: card processing, imports, exports |
| `src/ops.ts`, `src/ops/` | File and AI work. An op in `src/ops/rpcOps.ts` is also a method on the `CORE` binding |
| `src/files/` | The files origin: signed uploads, downloads and thumbnails |
| `src/media/`, `src/images/`, `src/storage/`, `src/ai/`, `src/http/` | Containers and screenshots, images, R2, Workers AI, safe fetching |
| `migrations/vault/`, `migrations/global/` | SQL for each database |
| `src/backend/test/` | Test helpers; start with `src/backend/test/vaultScenario.ts` |

The request and answer schemas live in `packages/api`, not here.

## The life of a `/v1` request

1. `src/edge/apiProxy.ts` identifies the caller and applies the coarse limits.
2. `src/backend/reads/v1/http.ts` checks the request's credential.
3. `src/backend/reads/v1/operation.ts` decodes the parameters, query and body once, by the contract (`packages/api/src/requestCheck.ts`), and answers a bad request itself. It then calls the caller's vault, `src/backend/vault/userVault.ts`. For an API key or connected app, that call also charges its request limit.
4. In the vault, a read is found in `src/backend/reads/v1/reads.ts` and a write in `src/backend/writes/v1/serve.ts`. Each names its domain's handler.
5. A write runs in one transaction (`src/backend/writes/run.ts`). Work for outside the vault is saved as an outbox row in that transaction, and the vault's alarm sends it (`src/backend/background/dispatch.ts`).
6. Once the write commits, `src/backend/vault/live.ts` tells open apps what changed.

## Rules that break things

- **Never wait inside a write.** A fetch, D1 or R2 call in the transaction stops it and undoes everything. Read what you need first, or queue the work.
- **Write cards only through `src/backend/cards/cardWrites.ts`.** It keeps search, tags, folders, links and embeddings in step.
- **Never rename a Workflow step.** Runs in progress replay by step name. Add new steps after the existing ones, and pass the run's guard with every write. More in `.agents/skills/teak-core-worker/SKILL.md`.
- **Never edit a migration that is on main.** Add the next number, and check main for that number just before you push. Migrations and backfills need the owner's approval.
- **Only add to `/v1`.** Installed apps update late, so a field can't change shape or go away.
- **Never fetch a user's URL directly.** Use `safeHttpClientLayer` (`src/http/safeHttpClient.ts`), which checks every redirect. `vendorHttpClientLayer` is only for fixed vendor addresses.
- **Check R2 before serving a cached file.** Signed links can outlive a deletion.
- **Keep card data out of logs.** AI prompts hold it, so keep `collectLog: false` and `skipCache: true`.
- **Only the message survives a failed Workflow step.** Keep one Effect per `step.do` body with `effectSteps`, and read the error with `filesOpErrorCode`.
- **Write Effects, not Promises.** Refuse with `Effect.fail`; `Effect.die` is for bugs.

## Read next

- A new `/v1` operation: `bun run new:operation` adds it to every file that names one
- A new field, operation, index or sweep: `apps/docs/content/docs/(open-source)/adding-a-feature.mdx`
- How one part works: "Core Worker" in `apps/docs/content/docs/(open-source)/workspaces.mdx`
- Proving it on a running stack: `.agents/skills/verify-teak/features/backend.md`
- Deploys, secrets and restoring a vault: `.agents/runbooks/operations.md`
