---
name: verify-workflow-dispatch
description: Model-check Convex's workflow dispatch outbox and the Core Worker's dispatch and reconcile with TLA+. Use for any change to packages/convex/workflowDispatch.ts, workflowDispatch/outbox.ts, the workflowDispatchWatchdog cron, the workflowDispatches table, or the Core Worker's runDispatch, runReported or reconcileWorkflows, or when a retry, stall or duplicate-run bug is suspected there.
---

# Verify the workflow dispatch outbox

`packages/convex/formal/workflowDispatch/WorkflowDispatch.tla` checks every order of saves, flushes, OCC conflicts, Worker replies, crashes, run endings and reconcile passes, within small bounds. Run it on every change to the code it covers.

Scope: it models Convex's outbox, which still runs for self-hosted deployments and the Convex dev deployment, and the Core Worker side every backend shares. teak-api's vault outbox (`apps/api-worker/src/background/dispatch.ts`, run by the vault's alarm), which serves Teak's own accounts, is not modeled.

## Does your change touch it?

Yes if the diff touches any file below since the sync commit:

```bash
git diff --stat 02d250d69a6f48432ac95c6be4aa051d5654cc74 -- packages/convex/workflowDispatch.ts packages/convex/workflowDispatch/outbox.ts packages/convex/telemetry/crons.ts packages/convex/schema.ts apps/core-worker/src/workflows/dispatch.ts apps/core-worker/src/workflows/runtime.ts apps/core-worker/src/scheduled/workflowReconcile.ts
```

| File | What the model covers |
| --- | --- |
| `packages/convex/workflowDispatch.ts` | `claim` and `claimRow` (page of due rows, `prepare` skip, the reflush after a full page of skips), `release` (`retryDelayMs` order, `MAX_DISPATCH_ATTEMPTS`, one flush per distinct `notBefore`), `flush` (rounds, `claimRetryDelayMs`, `MAX_CLAIM_RETRY_ATTEMPTS`), `complete` (`WORKFLOW_INSTANCE_MISSING` reset), `listStale` order, `markReconciled`, the re-arm in `pruneFinished` |
| `packages/convex/workflowDispatch/outbox.ts` | `insertDispatch` and `scheduleFlush` (one flush per save) |
| `packages/convex/telemetry/crons.ts` | `workflowDispatchWatchdog` re-arm on `stalledPending` |
| `packages/convex/schema.ts` | `workflowDispatches`: `state`, `attempts`, `notBefore`, `sentAt`, `lastReconciledAt`, `instanceId` |
| `apps/core-worker/src/workflows/dispatch.ts` | `runDispatch`: `createBatch` under the row's `instanceId`, `DUPLICATE_INSTANCE_CODES` count as accepted |
| `apps/core-worker/src/workflows/runtime.ts` | `runReported`: the last step reports the end, and the report can be lost |
| `apps/core-worker/src/scheduled/workflowReconcile.ts` | `reconcileWorkflows`: look up each listed instance, complete or keep open |

Move the sync commit forward only after checking, file by file against the table, that the model still describes the code at the new commit.

## Run it

```bash
bun run formal          # all four configs, about four minutes
bun run formal Current  # only configs whose name contains Current
```

It needs Java 11+ (`JAVA_HOME` or `java` on `PATH`). The first run downloads TLC 1.7.4 to `node_modules/.cache/` and checks its sha256. Each config prints `PASS` or `FAIL`:

| Config | Checks | Passes when |
| --- | --- | --- |
| `Current.cfg` | today's code, safety, 2 rows, 3 attempts, a claim page of 2, 2 flush rounds | no error |
| `CurrentLiveness.cfg` | today's code, liveness, 1 flush round | no error |
| `Pre851ClaimDies.cfg` | replays #851: a claim that lost its OCC retries killed the flush | `DueRowHasFlush` is violated |
| `Pre799StaleStarvation.cfg` | replays #799: `listStale` served the oldest runs only | `FinishedIsSettled` is violated |

A config with a `\* expect:` line passes only when TLC reports that property violated, so every run proves the check can still fail.

## What it checks

| Property | Holds when | Harm when broken |
| --- | --- | --- |
| `DueRowHasFlush` | a due pending row has a flush scheduled or running (unless a flush died or spent its claim retries) | work waits up to about 75 minutes for an unrelated save or the watchdog |
| `OneRunPerRow` | a row's workflow starts once, however often sent | a card processed or an export run twice |
| `OneFlushPerRow` | one flush holds a row between claim and release | two flushes dispatch the same row |
| `DeadLetterOnlyAtMax` | a row is given up only after `MAX_DISPATCH_ATTEMPTS` sends | work dropped while retries remain |
| `TerminalStays` | `done` and `failed` rows never change | a finished run sent or reported again |
| `PendingIsTaken` | every pending row is eventually claimed | a row stuck pending |
| `FinishedIsSettled` | an ended run's row becomes `done` or `failed`, even while others never end | a row stays `sent` forever |

## Reading a result

If the pstack `/statechart` skill is installed, use it: it tells a violation as its shortest path and draws a pass's state chart. Otherwise read TLC's trace: each `State N: <Action line ...>` names a step, matching the code: `Save` (`insertDispatch`), `FlushStart`, `ClaimOk` and `ClaimConflict` (`claim`), `Dispatch` (`runDispatch`), `Release`, `FlushCrash`, `InstanceEnds` (`runReported`), `Tick` (time), `Watchdog` (`workflowDispatchWatchdog` and `pruneFinished`), `ReconcileList`, `ReconcileCheck` and `ReconcileEnd` (`reconcileWorkflows`).

## Real bug or modeling error?

Walk the trace against the code, one step at a time.

- Every step is something the code can do, in that order, with the same writes: a real bug. Report it in the code's words. Don't weaken the property or shrink a bound to pass. If it can't be fixed in the same change, add a config with an `\* expect:` line naming the property it breaks.
- A step the code can't take, or one mutation split into two steps (or the reverse): the model is wrong. Fix the action and say so in the PR.
- `TLC error` is a parse or semantic error in the `.tla` or `.cfg`, not a verdict.
- A replay config that stops failing has lost the behavior its bug needs. Find out why first.

To model an intended change, edit the matching action in `WorkflowDispatch.tla` (one action per mutation or Worker call), run `bun run formal`, then update the table and the sync commit.

## What it leaves out

- Non-`workflow` kinds (`analyticsEvent`, `deleteObjects`, `markDelivered`, `objectDeletionDispatch.deliveredAfterMs`) and kind handlers (`prepare` beyond a skip, `onFailure`, `onRunEnded`, `terminate`). An errored run settles as `done`, not `failed`.
- Exact time: retry delays keep only their order, the watchdog fires only with no flush in flight, `staleAfterMs` outlasts any flush; no jitter or OCC cost (a claim may conflict at any claim).
- It assumes Cloudflare keeps finished instances long enough to reconcile, a reconcile `complete` never fails, and the flush is configured.
- Bounds are set in each `.cfg`. After a flush dies, `DueRowHasFlush` stops checking for that run.
