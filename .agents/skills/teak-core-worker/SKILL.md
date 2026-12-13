---
name: teak-core-worker
description: Change or debug Teak's Cloudflare Core Worker in apps/core-worker, which is also the backend. Use for the app API, the public API and MCP server, D1 and the per-account vaults, Save by email, Workflows, Queues, Durable Objects, Containers, R2, KV, Workers AI, Vectorize, the API/MCP edge proxy, either Wrangler config, or a card-processing, import, export or deletion run.
---

# Teak Core Worker

For deployments and Cloudflare settings see `.agents/runbooks/core-worker.md`. For untrusted URLs and Effect step boundaries see `apps/docs/content/docs/(open-source)/workspaces.mdx`.

## Replay traps

- Workflow step names are durable history: never rename one; add new steps after the existing ones.
- Every card-processing write carries the run's processing revision (`guardOf(job)`); a stale write ends the run as skipped. Every run reports its end through the gateway.
- A `NonRetryableError` reaches the workflow as a plain `Error` whose message starts with `NonRetryableError: `; match step errors with that prefix in mind.

## Prove the change

1. Engine-dependent behavior (retries, errors crossing a step, completion reports) gets a case in `src/workflows/cardProcessing/engine.test.ts`.
2. For user-visible behavior, follow `.agents/skills/verify-teak/features/backend.md` on the local stack.

Report changes, commands with results, and what you couldn't reach (Containers without Docker, remote bindings without a Cloudflare token).
