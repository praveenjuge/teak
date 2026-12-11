---
name: teak-core-worker
description: Change or debug Teak's Cloudflare Core Worker in apps/core-worker, which is also the backend. Use for the app API, the public API and MCP server, D1 and the per-account vaults, Save by email, Workflows, Queues, Durable Objects, Containers, R2, KV, Workers AI, Vectorize, the API/MCP edge proxy, either Wrangler config, or a card-processing, import, export or deletion run.
---

# Teak Core Worker

Read "Rules every change keeps" in `apps/docs/content/docs/(open-source)/architecture.mdx` and "Core Worker (`apps/core-worker`)" (with its agents-only internals) in `apps/docs/content/docs/(open-source)/workspaces.mdx`, and `.agents/runbooks/core-worker.md` for anything about deploying, secrets or Teak's own Cloudflare settings. Load the `wrangler`, `workers-best-practices` and `durable-objects` skills as needed.

## Invariants

- Workflow step names are durable history: never rename one; add new steps after the existing ones.
- Every card-processing write carries the run's processing revision (`guardOf(job)`); a stale write ends the run as skipped. Every run reports its end through the gateway.
- A `NonRetryableError` reaches the workflow as a plain `Error` whose message starts with `NonRetryableError: `; match step errors with that prefix in mind.
- After changing `wrangler.jsonc`, run `bun run generate` and commit the regenerated `apps/core-worker/self-host/wrangler.jsonc` with it; never edit that file by hand (`scripts/repo/generated-copies.test.ts` checks).
- `worker-configuration.d.ts` is git-ignored; `bun install` and the `generate` task that typecheck runs first write it from `wrangler.jsonc` (`bun run generate` by hand).
- A D1 or vault schema change is a new hand-written SQL file in `migrations/global` or `migrations/vault` (statements split by `--> statement-breakpoint`), the table definition in `src/backend/global/schema.ts` or `src/backend/vault/schema/` changed to match (`migrations.test.ts` checks every migrated table against them), and for the vault the file added to `VAULT_MIGRATION_FILES` in `src/backend/vault/vaultMigrations.ts`. Never edit a shipped migration.

## Prove the change

1. In `apps/core-worker`: `bun test <file>`, then `bun run test` and `bun run typecheck`.
2. Engine-dependent behavior (retries, errors crossing a step, completion reports) gets a case in `src/workflows/cardProcessing/engine.test.ts`.
3. For user-visible behavior, follow `.agents/skills/verify-teak/features/backend.md` on the local stack.

Report changes, commands with results, and what you couldn't reach (Containers without Docker, remote bindings without a Cloudflare token).
