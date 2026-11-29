---
name: verify-workflow-dispatch
description: Model-check the workflow dispatch outbox (claim, release, flush, complete, the watchdog and the Core Worker's dispatch and reconcile) with TLA+ before and after changing it. Use for any change to packages/convex/workflowDispatch.ts, workflowDispatch/outbox.ts, the workflowDispatchWatchdog cron, the workflowDispatches table, or the Core Worker's runDispatch, runReported or reconcileWorkflows, and whenever a background-job retry, stall or duplicate-run bug is suspected there.
---

# Verify the workflow dispatch outbox

Tests check the orders of events someone wrote down. `packages/convex/formal/workflowDispatch/WorkflowDispatch.tla` checks every order of saves, flushes, OCC conflicts, Worker replies, crashes, run endings and reconcile passes, within small bounds. Run it on every change to the code it covers.

## Does your change touch it?

Yes if the diff touches any file below. Compare with the sync commit:

```bash
git diff --stat 02d250d69a6f48432ac95c6be4aa051d5654cc74 -- packages/convex/workflowDispatch.ts packages/convex/workflowDispatch/outbox.ts packages/convex/telemetry/crons.ts packages/convex/schema.ts apps/core-worker/src/workflows/dispatch.ts apps/core-worker/src/workflows/runtime.ts apps/core-worker/src/scheduled/workflowReconcile.ts
```

| File | What the model covers |
| --- | --- |
| `packages/convex/workflowDispatch.ts` | `claim` and `claimRow` (page of due rows, `prepare` skip, the reflush after a full page of skips), `release` (`retryDelayMs` order, `MAX_DISPATCH_ATTEMPTS`, one flush at the earliest `notBefore`), `flush` (rounds, `claimRetryDelayMs`, `MAX_CLAIM_RETRY_ATTEMPTS`), `complete` (`WORKFLOW_INSTANCE_MISSING` reset), `listStale` order, `markReconciled`, the re-arm in `pruneFinished` |
| `packages/convex/workflowDispatch/outbox.ts` | `insertDispatch` and `scheduleFlush` (one flush per save) |
| `packages/convex/telemetry/crons.ts` | `workflowDispatchWatchdog` re-arm on `stalledPending` |
| `packages/convex/schema.ts` | `workflowDispatches`: `state`, `attempts`, `notBefore`, `sentAt`, `lastReconciledAt`, `instanceId` |
| `apps/core-worker/src/workflows/dispatch.ts` | `runDispatch`: `createBatch` under the row's `instanceId`, `DUPLICATE_INSTANCE_CODES` count as accepted |
| `apps/core-worker/src/workflows/runtime.ts` | `runReported`: the last step reports the end, and the report can be lost |
| `apps/core-worker/src/scheduled/workflowReconcile.ts` | `reconcileWorkflows`: look up each listed instance, complete or keep open |

Sync commit: `02d250d69a6f48432ac95c6be4aa051d5654cc74`. Move it forward only after you have checked that the model still describes the code at the new commit, file by file against the table.

## Run it

```bash
bun run formal
```

It needs Java 11 or newer (`JAVA_HOME`, or `java` on `PATH`). The first run downloads TLC 1.7.4 to `node_modules/.cache/` and checks its sha256. All five configs take about a minute. `bun run formal Current` runs only the configs whose name contains `Current`.

Each config prints `PASS` or `FAIL`:

| Config | Checks | Passes when |
| --- | --- | --- |
| `Current.cfg` | today's code, safety, 2 rows, 2 attempts, 2 flush rounds | no error |
| `CurrentLiveness.cfg` | today's code, liveness, 1 flush round | no error |
| `Pre851ClaimDies.cfg` | replays 5b09bfe0c (#851): a claim that lost its OCC retries killed the flush | `DueRowHasFlush` is violated |
| `Pre799StaleStarvation.cfg` | replays 4cf6c2391 (#799): `listStale` served the oldest runs only | `FinishedIsSettled` is violated |
| `FindingReleaseStrandsLaterRows.cfg` | today's code with a claim page of 2 | `DueRowHasFlush` is violated (open finding) |

A config with a `\* expect:` line passes only when TLC reports that property violated, so every run proves the check can still fail.

## What it checks

| Property | In plain words | The harm when it breaks |
| --- | --- | --- |
| `DueRowHasFlush` | A due pending row always has a flush scheduled or running, unless a flush died or used up its claim retries. | A card's processing, import or export waits for the next unrelated save or the hourly watchdog, up to about 75 minutes. |
| `OneRunPerRow` | A row's workflow starts once, however often the row is sent. | A card is processed twice, or an export runs twice. |
| `OneFlushPerRow` | Only one flush holds a row between its claim and its release. | Two flushes dispatch and release the same row. |
| `DeadLetterOnlyAtMax` | The dispatcher gives up on a row only after `MAX_DISPATCH_ATTEMPTS` sends. | Work is dropped while retries remain. |
| `TerminalStays` | `done` and `failed` rows never change state. | A finished run is sent again or reported twice. |
| `PendingIsTaken` | Every pending row is eventually taken by a claim. | A row is stuck pending for good. |
| `FinishedIsSettled` | A row whose run ended is eventually `done` or `failed`, even while other runs never end. | A row stays `sent` forever. |

The open finding: `release` sends rows with different attempt counts back to pending with different `notBefore` values but schedules one flush, at the earliest. That flush takes the rows due by then and ends, and the later rows come due with nothing on the way.

## Reading a result

Read every result with the pstack `/statechart` skill when it runs on your machine: it tells a violation as its shortest path in plain words and draws the state chart of a pass. Without it, read TLC's trace. Each `State N: <Action line ...>` names the step, and the action names match the code: `Save` (`insertDispatch`), `FlushStart`, `ClaimOk` and `ClaimConflict` (`claim`), `Dispatch` (`runDispatch`), `Release` (`release`), `FlushCrash`, `InstanceEnds` (`runReported`), `Tick` (time passing), `Watchdog` (`workflowDispatchWatchdog` and `pruneFinished`), `ReconcileList`, `ReconcileCheck` and `ReconcileEnd` (`reconcileWorkflows`).

## Real bug or modeling error?

Walk the trace against the code, one step at a time.

- Every step is something the code can do, in that order, with the same writes: it is a real bug. Report it with the steps in the code's words. Do not weaken the property or shrink a bound to make it pass. If it can't be fixed in the same change, record it as a config with an `\* expect:` line, the way `FindingReleaseStrandsLaterRows.cfg` does.
- A step does something the code can't, or two steps the code does in one mutation appear split (or the reverse): the model is wrong. Fix the action and say so in the PR.
- `TLC error` in the output is a parse or semantic error in the `.tla` or `.cfg`, not a verdict.
- A replay config that stops failing means the model lost the behavior that bug needs. Find out why before changing anything else.

## Updating the model for an intended change

Change the matching action in `WorkflowDispatch.tla`, keep each action to one mutation or one Worker call, run `bun run formal`, then update the coverage table and the sync commit. A fix for the open finding should make `FindingReleaseStrandsLaterRows.cfg` report no error: then drop its `expect` line and raise `ClaimPage` in `Current.cfg` to 2 if the run stays short.

## What it leaves out

- Only the `workflow` delivery kinds. `analyticsEvent` and `deleteObjects` rows, `markDelivered` and `objectDeletionDispatch.deliveredAfterMs` are not modeled.
- An errored run settles its row as `done` in the model; the code marks it `failed` by the same path and calls `onFailure`. Kind handlers (`prepare` beyond a skip, `onFailure`, `onRunEnded`, `terminate` lists) are not modeled.
- Time is coarse. Retry delays keep only their order, the watchdog fires only when no flush is in flight (the hour between runs), and `staleAfterMs` outlasts any flush. Jitter, page sizes as performance and OCC cost are not modeled; a claim conflict is a choice the checker may make at any claim.
- Cloudflare keeps finished instances long enough for the reconcile to see them, a `complete` call from the reconcile never fails, and the flush is configured.
- Bounds: 2 rows, 1 to 3 attempts, 1 claim retry, a claim page of 1 (2 in the finding) and a stale page of 1, set in each `.cfg`. After a flush dies, `DueRowHasFlush` stops checking for the rest of that run.
