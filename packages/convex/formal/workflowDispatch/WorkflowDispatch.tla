--------------------------- MODULE WorkflowDispatch ---------------------------
\* The workflow dispatch outbox. A save queues a workflowDispatches row,
\* flushes hand due rows to the Core Worker, and the Worker starts one
\* Cloudflare Workflow per row under the row's deterministic instanceId.
\* Names follow the code:
\*   packages/convex/workflowDispatch.ts: claim, release, flush, complete,
\*     listStale, markReconciled, pruneFinished
\*   packages/convex/workflowDispatch/outbox.ts: insertDispatch, scheduleFlush
\*   packages/convex/telemetry/crons.ts: workflowDispatchWatchdog
\*   apps/core-worker/src/workflows/dispatch.ts: runDispatch
\*   apps/core-worker/src/workflows/runtime.ts: runReported
\*   apps/core-worker/src/scheduled/workflowReconcile.ts: reconcileWorkflows
\* Each action is one Convex mutation, one Worker call, or one step of an
\* action between them. .agents/skills/verify-workflow-dispatch/SKILL.md says
\* how to run the check and what the model leaves out.
EXTENDS Integers, Sequences, FiniteSets, Bags

CONSTANTS
    Rows,             \* rows of the "workflow" delivery kinds
    MaxAttempts,      \* MAX_DISPATCH_ATTEMPTS (20)
    ClaimPage,        \* CLAIM_PAGE (16)
    FlushRounds,      \* rounds of the loop in flush (10)
    MaxClaimRetries,  \* MAX_CLAIM_RETRY_ATTEMPTS (8)
    StalePage,        \* STALE_PAGE in workflowReconcile.ts (200)
    CronFlushCap,     \* stands for the hour between cron runs, see Watchdog
    ClaimFailure,     \* "retry" today, "dies" before 5b09bfe0c (#851)
    StaleOrder        \* "rotate" today, "sentAt" before 4cf6c2391 (#799)

ASSUME /\ ClaimFailure \in {"retry", "dies"}
       /\ StaleOrder \in {"rotate", "sentAt"}
       /\ ClaimPage >= 1 /\ FlushRounds >= 1 /\ StalePage >= 1

VARIABLES
    row,       \* row[r]: state, attempts, wait (ticks until notBefore)
    inst,      \* status of the Worker instance named by row r's instanceId
    starts,    \* how many instances the Worker started for row r
    queued,    \* bag of scheduled flushes: claimRetry argument, ticks until due
    running,   \* bag of flush actions in progress: pc, round, claimRetry, rows held
    recon,     \* the Core Worker's reconcile run: pc, page left to check, runs still open
    sentSeq,   \* sent rows in sentAt order
    reconSeq,  \* sent rows that have lastReconciledAt, in that order
    backstop   \* a flush died or used up its claim retries, so the watchdog must step in

vars == <<row, inst, starts, queued, running, recon, sentSeq, reconSeq, backstop>>

Terminal == {"done", "failed"}

Min(S) == CHOOSE x \in S : \A y \in S : x <= y

(* Rows that share a sentAt or lastReconciledAt: the index orders them by  *)
(* _id, a fixed order.                                                     *)
AsSeq(S) == CHOOSE s \in [1..Cardinality(S) -> S] :
                \A i, j \in DOMAIN s : i # j => s[i] # s[j]

Without(s, S) == SelectSeq(s, LAMBDA x : x \notin S)
Take(s, n) == SubSeq(s, 1, IF Len(s) < n THEN Len(s) ELSE n)

Schedule(B, claimRetry, ticks) ==
    B (+) SetToBag({[claimRetry |-> claimRetry, ticks |-> ticks]})
Drop(B, e) == B (-) SetToBag({e})
Put(B, e) == B (+) SetToBag({e})

InFlight == BagCardinality(queued) + BagCardinality(running)

Due(r) == row[r].state = "pending" /\ row[r].wait = 0
Held(r) == \E f \in BagToSet(running) : r \in f.held

(* isStale: sent longer ago than the kind's staleAfterMs, which is hours   *)
(* and outlasts any flush action, so a row a flush still holds is never    *)
(* stale.                                                                  *)
Stale(r) == row[r].state = "sent" /\ ~Held(r)

(* retryDelayMs doubles from 30s. claim only compares notBefore with now,  *)
(* so the model keeps the order and waits `attempts` ticks.                *)
RetryDelay(attempts) == attempts

Init ==
    /\ row = [r \in Rows |->
                [state |-> "none", attempts |-> 0, wait |-> 0]]
    /\ inst = [r \in Rows |-> "none"]
    /\ starts = [r \in Rows |-> 0]
    /\ queued = EmptyBag
    /\ running = EmptyBag
    /\ recon = [pc |-> "idle", page |-> <<>>, open |-> {}]
    /\ sentSeq = <<>>
    /\ reconSeq = <<>>
    /\ backstop = FALSE

(* insertDispatch: the row is due now and schedules its own flush.         *)
Save ==
    \E r \in Rows :
        /\ row[r].state = "none"
        /\ row' = [row EXCEPT ![r].state = "pending"]
        /\ queued' = Schedule(queued, 0, 0)
        /\ UNCHANGED <<inst, starts, running, recon, sentSeq, reconSeq, backstop>>

(* The Convex scheduler starts a flush whose time has come.                *)
FlushStart ==
    \E q \in BagToSet(queued) :
        /\ q.ticks = 0
        /\ queued' = Drop(queued, q)
        /\ running' = Put(running, [pc |-> "claim", round |-> 0,
                                    claimRetry |-> q.claimRetry, held |-> {}])
        /\ UNCHANGED <<row, inst, starts, recon, sentSeq, reconSeq, backstop>>

(* The end of a round in flush: the next claim, or after the last round    *)
(* runAfter(0, flush, {}) and the action ends.                             *)
AfterRound(f, rest, q) ==
    IF f.round + 1 < FlushRounds
    THEN /\ running' = Put(rest, [f EXCEPT !.pc = "claim", !.round = @ + 1,
                                           !.held = {}])
         /\ queued' = q
    ELSE /\ running' = rest
         /\ queued' = Schedule(q, 0, 0)

(* claim: one mutation reads a page of due rows (by_state_and_notBefore)   *)
(* and settles each with claimRow. The model's clock is coarser than       *)
(* notBefore, so any page of due rows may be read. prepare() may skip a    *)
(* superseded run, which settles it as done.                               *)
ClaimOk ==
    \E f \in BagToSet(running) :
        /\ f.pc = "claim"
        /\ LET due == {r \in Rows : Due(r)}
               size == IF Cardinality(due) < ClaimPage
                       THEN Cardinality(due) ELSE ClaimPage
               rest == Drop(running, f)
           IN \E page \in {P \in SUBSET due : Cardinality(P) = size} :
              \E skipped \in SUBSET page :
              LET claimed == page \ skipped IN
              /\ row' = [r \in Rows |->
                    CASE r \in skipped ->
                            [row[r] EXCEPT !.state = "done", !.wait = 0]
                      [] r \in claimed ->
                            [row[r] EXCEPT !.state = "sent", !.attempts = @ + 1,
                                           !.wait = 0]
                      [] OTHER -> row[r]]
              /\ sentSeq' = sentSeq \o AsSeq(claimed)
              /\ IF claimed = {}
                   (* A full page of superseded runs schedules a flush for     *)
                   (* the rows behind it.                                      *)
                   THEN /\ running' = rest
                        /\ queued' = IF size = ClaimPage
                                     THEN Schedule(queued, 0, 0) ELSE queued
                   ELSE /\ running' = Put(rest, [f EXCEPT !.pc = "dispatch",
                                                          !.held = claimed])
                        /\ UNCHANGED queued
        /\ UNCHANGED <<inst, starts, recon, reconSeq, backstop>>

(* claim exhausts Convex's own OCC retries and throws. Nothing is written. *)
ClaimConflict ==
    \E f \in BagToSet(running) :
        /\ f.pc = "claim"
        /\ running' = Drop(running, f)
        /\ CASE ClaimFailure = "dies" ->
                  (* Before #851 the error escaped flush, and Convex does not  *)
                  (* retry a failed action.                                    *)
                  UNCHANGED <<queued, backstop>>
             [] f.claimRetry < MaxClaimRetries ->
                  (* runAfter(claimRetryDelayMs(claimRetry), flush,            *)
                  (*          {claimRetry: claimRetry + 1})                    *)
                  /\ queued' = Schedule(queued, f.claimRetry + 1, 0)
                  /\ UNCHANGED backstop
             [] OTHER ->
                  (* claimRetryDelayMs is null: report and stop. The watchdog  *)
                  (* re-arms a flush once rows pass PENDING_STALL_MS.          *)
                  /\ backstop' = TRUE
                  /\ UNCHANGED queued
        /\ UNCHANGED <<row, inst, starts, recon, sentSeq, reconSeq>>

(* callCoreWorkerOp("dispatch") runs runDispatch, whose createBatch starts *)
(* each instance under the row's instanceId. An id that exists already is  *)
(* a duplicate (DUPLICATE_INSTANCE_CODES) and counts as accepted. Per row: *)
(*   ok        started or duplicate, and reported accepted                 *)
(*   lost      started, but the call threw before flush saw the result     *)
(*   rejected  not started (declined, workflow_missing, create failed)     *)
Dispatch ==
    \E f \in BagToSet(running) :
        /\ f.pc = "dispatch"
        /\ \E outcome \in [f.held -> {"ok", "lost", "rejected"}] :
           LET created == {r \in f.held : outcome[r] # "rejected"}
               fresh == {r \in created : inst[r] = "none"}
               failed == {r \in f.held : outcome[r] # "ok"}
               rest == Drop(running, f)
           IN /\ inst' = [r \in Rows |-> IF r \in fresh THEN "running" ELSE inst[r]]
              /\ starts' = [r \in Rows |->
                              IF r \in fresh THEN starts[r] + 1 ELSE starts[r]]
              /\ IF failed = {}
                   THEN AfterRound(f, rest, queued)
                   ELSE /\ running' = Put(rest, [f EXCEPT !.pc = "release",
                                                          !.held = failed])
                        /\ UNCHANGED queued
        /\ UNCHANGED <<row, recon, sentSeq, reconSeq, backstop>>

(* release: a row still sent goes back to pending for retryDelayMs, or     *)
(* fails once it used MAX_DISPATCH_ATTEMPTS. One flush is scheduled, at    *)
(* the earliest notBefore.                                                 *)
Release ==
    \E f \in BagToSet(running) :
        /\ f.pc = "release"
        /\ LET sent == {r \in f.held : row[r].state = "sent"}
               dead == {r \in sent : row[r].attempts >= MaxAttempts}
               back == sent \ dead
               q == IF back = {} THEN queued
                    ELSE Schedule(queued, 0,
                                  Min({RetryDelay(row[r].attempts) : r \in back}))
           IN /\ row' = [r \in Rows |->
                    CASE r \in dead ->
                            [row[r] EXCEPT !.state = "failed"]
                      [] r \in back ->
                            [row[r] EXCEPT !.state = "pending",
                                           !.wait = RetryDelay(row[r].attempts)]
                      [] OTHER -> row[r]]
              /\ sentSeq' = Without(sentSeq, sent)
              /\ reconSeq' = Without(reconSeq, sent)
              /\ AfterRound(f, Drop(running, f), q)
        /\ UNCHANGED <<inst, starts, recon, backstop>>

(* A flush action dies (timeout, restart) before release. Rows it holds    *)
(* stay sent, with or without an instance, until the reconcile looks them  *)
(* up. Dying earlier leaves the same rows behind: a death before the       *)
(* Worker call matches a "rejected" dispatch followed by this step, and a  *)
(* death before a claim matches a flush that used up its claim retries.    *)
FlushCrash ==
    \E f \in BagToSet(running) :
        /\ f.pc = "release"
        /\ running' = Drop(running, f)
        /\ backstop' = TRUE
        /\ UNCHANGED <<row, inst, starts, queued, recon, sentSeq, reconSeq>>

Later(q) == [q EXCEPT !.ticks = IF @ > 0 THEN @ - 1 ELSE 0]

(* Time passes: backoffs (notBefore) and scheduled delays count down.      *)
Tick ==
    /\ \/ \E r \in Rows : row[r].state = "pending" /\ row[r].wait > 0
       \/ \E q \in BagToSet(queued) : q.ticks > 0
    /\ row' = [r \in Rows |->
                 IF row[r].state = "pending" /\ row[r].wait > 0
                 THEN [row[r] EXCEPT !.wait = @ - 1] ELSE row[r]]
    /\ queued' = BagOfAll(Later, queued)
    /\ UNCHANGED <<inst, starts, running, recon, sentSeq, reconSeq, backstop>>

(* workflowDispatchWatchdog, hourly: a pending row past PENDING_STALL_MS   *)
(* re-arms a flush. pruneFinished, which the hourly reconcile calls, does  *)
(* the same, so this one action stands for both. An hour outlasts any      *)
(* flush, so a cron fires only while fewer than CronFlushCap flushes are   *)
(* in flight; with nothing in flight a due row waits until it counts as    *)
(* stalled.                                                                *)
Watchdog ==
    /\ \E r \in Rows : Due(r)
    /\ InFlight < CronFlushCap
    /\ queued' = Schedule(queued, 0, 0)
    /\ UNCHANGED <<row, inst, starts, running, recon, sentSeq, reconSeq, backstop>>

(* complete: the run reports that it ended. Only a pending or sent row     *)
(* changes. WORKFLOW_INSTANCE_MISSING sends a sent row back to pending     *)
(* while attempts remain, and fails it after that. A run that errored      *)
(* settles its row as failed by the same path a completed run settles it   *)
(* as done, so the model settles every ended run as done, and "failed"     *)
(* below always means the dispatcher gave up.                              *)
Complete(r, missing) ==
    IF row[r].state \notin {"pending", "sent"}
    THEN UNCHANGED <<row, queued, sentSeq, reconSeq>>
    ELSE /\ sentSeq' = Without(sentSeq, {r})
         /\ reconSeq' = Without(reconSeq, {r})
         /\ IF missing /\ row[r].state = "sent" /\ row[r].attempts < MaxAttempts
              THEN /\ row' = [row EXCEPT ![r].state = "pending", ![r].wait = 0]
                   /\ queued' = Schedule(queued, 0, 0)
              ELSE /\ row' = [row EXCEPT ![r].state = IF missing THEN "failed"
                                                      ELSE "done",
                                         ![r].wait = 0]
                   /\ UNCHANGED queued

(* runReported: the run's last step reports how it ended, then the         *)
(* instance finishes. A report can fail every retry and be lost. The two   *)
(* are one step here: a reconcile between them sees a running instance and *)
(* changes nothing.                                                        *)
InstanceEnds ==
    \E r \in Rows :
        /\ inst[r] = "running"
        /\ inst' = [inst EXCEPT ![r] = "ended"]
        /\ \/ Complete(r, FALSE)
           \/ UNCHANGED <<row, queued, sentSeq, reconSeq>>
        /\ UNCHANGED <<starts, running, recon, backstop>>

(* listStale: stale runs the reconcile never checked, oldest send first,   *)
(* then the ones it checked longest ago. Before #799 it read the oldest    *)
(* sends only, so runs still going could fill every page.                  *)
StaleList ==
    IF StaleOrder = "rotate"
    THEN SelectSeq(sentSeq, LAMBDA r : Stale(r) /\
                                       \A i \in 1..Len(reconSeq) : reconSeq[i] # r)
         \o SelectSeq(reconSeq, Stale)
    ELSE SelectSeq(sentSeq, Stale)

(* A run with no stale row changes nothing, so the model skips it.         *)
ReconcileList ==
    /\ recon.pc = "idle"
    /\ StaleList # <<>>
    /\ recon' = [pc |-> "check", page |-> Take(StaleList, StalePage), open |-> {}]
    /\ UNCHANGED <<row, inst, starts, queued, running, sentSeq, reconSeq, backstop>>

(* reconcileWorkflows looks up each listed instance: a finished one is     *)
(* completed, a missing one is completed with WORKFLOW_INSTANCE_MISSING,   *)
(* and a running one stays open.                                           *)
ReconcileCheck ==
    /\ recon.pc = "check"
    /\ recon.page # <<>>
    /\ LET r == Head(recon.page) IN
       IF inst[r] = "running"
       THEN /\ recon' = [recon EXCEPT !.page = Tail(@), !.open = @ \cup {r}]
            /\ UNCHANGED <<row, queued, sentSeq, reconSeq>>
       ELSE /\ recon' = [recon EXCEPT !.page = Tail(@)]
            /\ Complete(r, inst[r] = "none")
    /\ UNCHANGED <<inst, starts, running, backstop>>

(* markReconciled moves the open runs behind the unchecked ones (#799      *)
(* added it). pruneFinished's re-arm is part of Watchdog.                  *)
ReconcileEnd ==
    /\ recon.pc = "check"
    /\ recon.page = <<>>
    /\ reconSeq' = IF StaleOrder = "rotate"
                   THEN Without(reconSeq, recon.open)
                        \o SelectSeq(sentSeq, LAMBDA r : r \in recon.open)
                   ELSE reconSeq
    /\ recon' = [pc |-> "idle", page |-> <<>>, open |-> {}]
    /\ UNCHANGED <<row, inst, starts, queued, running, sentSeq, backstop>>

Next ==
    \/ Save \/ FlushStart
    \/ ClaimOk \/ ClaimConflict \/ Dispatch \/ Release \/ FlushCrash
    \/ InstanceEnds \/ Tick \/ Watchdog
    \/ ReconcileList \/ ReconcileCheck \/ ReconcileEnd

(* Saves, crashes, Worker outcomes and run endings get no fairness: they   *)
(* may never happen, or happen every time. Claims may conflict, but not    *)
(* forever. Flushes are interchangeable, so fairness is per step, not per  *)
(* flush.                                                                  *)
Fairness ==
    /\ WF_vars(FlushStart)
    /\ WF_vars(ClaimOk \/ ClaimConflict)
    /\ SF_vars(ClaimOk)
    /\ WF_vars(Dispatch \/ Release)
    /\ WF_vars(Tick)
    /\ WF_vars(Watchdog)
    /\ WF_vars(ReconcileList \/ ReconcileCheck \/ ReconcileEnd)

Spec == Init /\ [][Next]_vars /\ Fairness

-----------------------------------------------------------------------------

TypeOK ==
    /\ \A r \in Rows :
         /\ row[r].state \in {"none", "pending", "sent", "done", "failed"}
         /\ row[r].attempts \in 0..MaxAttempts
         /\ row[r].wait \in 0..MaxAttempts
    /\ inst \in [Rows -> {"none", "running", "ended"}]
    /\ recon.pc \in {"idle", "check"}

(* A row's workflow starts at most once, however often the row is sent:    *)
(* the instanceId is the row's own, so a second create is a duplicate.     *)
OneRunPerRow == \A r \in Rows : starts[r] <= 1

(* At most one flush holds a row between its claim and its release.        *)
OneFlushPerRow ==
    \A r \in Rows :
        BagCardinality([f \in {g \in BagToSet(running) : r \in g.held} |->
                          running[f]]) <= 1

(* The dispatcher gives up on a row only after MAX_DISPATCH_ATTEMPTS sends. *)
DeadLetterOnlyAtMax ==
    \A r \in Rows : row[r].state = "failed" => row[r].attempts >= MaxAttempts

(* A due pending row always has a flush scheduled or running, unless a     *)
(* flush died or used up its claim retries, which hands it to the watchdog. *)
DueRowHasFlush == backstop \/ InFlight > 0 \/ \A r \in Rows : ~Due(r)

(* done and failed are final.                                              *)
TerminalStays ==
    [][\A r \in Rows : row[r].state \in Terminal => row'[r].state = row[r].state]_vars

(* Every pending row is taken by a claim: sent, superseded or settled.     *)
PendingIsTaken == \A r \in Rows : row[r].state = "pending" ~> row[r].state # "pending"

(* A row whose run ended gets settled, even while other runs never end.    *)
FinishedIsSettled ==
    \A r \in Rows : inst[r] = "ended" ~> row[r].state \in Terminal

=============================================================================
