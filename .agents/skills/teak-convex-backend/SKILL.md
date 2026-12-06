---
name: teak-convex-backend
description: Change Teak's Convex backend in packages/convex the way the repository expects. Use for queries, mutations, actions, schema and index changes, the workflow dispatch outbox and RPC gateway, the public API and MCP server, and backend tests.
---

# Teak Convex backend

Convex serves no Teak accounts (they are on teak-api, `apps/api-worker`); it answers old app builds and self-hosted deployments. Before editing, read `packages/convex/_generated/ai/guidelines.md` and "Convex backend" in `apps/docs/content/docs/(open-source)/architecture.mdx`, plus `apps/docs/content/docs/(open-source)/adding-a-feature.mdx` for a new field, table, index, API operation, backfill or workflow step.

## Rules

- Propose any migration or backfill; run it only with explicit approval.
- Import from `@teak/convex`, `@teak/convex/_generated/dataModel` and `@teak/convex/shared/constants`.
- A public API operation ships on the API, MCP, SDK and CLI together (`scripts/repo/public-parity.ts`).
- Start card processing with `queueCardProcessing` (`packages/convex/card/processingRuns.ts`) through the dispatch outbox (`workflowDispatch/outbox.ts`). Delete objects only through `queueObjectDeletion` (`storage/objectDeletion.ts`). Keep the processing-revision guard on every gateway write.

## Prove the change

1. `bun run --cwd packages/convex test:unit` and `test:edge`, then `typecheck` and `lint`.
2. `bun run dev` runs teak-api, not Convex, so a Convex change can't be driven locally. If teak-api has a port of the behavior, change and drive that too (`.agents/skills/verify-teak`).

Report changes, commands with results, and what you couldn't reach.
