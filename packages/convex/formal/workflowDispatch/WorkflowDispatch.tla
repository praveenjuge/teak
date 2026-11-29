--------------------------- MODULE WorkflowDispatch ---------------------------
EXTENDS Integers, Sequences, FiniteSets, Bags

CONSTANTS
    Rows,
    MaxAttempts,
    ClaimPage,
    FlushRounds,
    MaxClaimRetries,
    StalePage,
    CronFlushCap,
    ClaimFailure,
    StaleOrder

ASSUME /\ ClaimFailure \in {"retry", "dies"}
       /\ StaleOrder \in {"rotate", "sentAt"}
       /\ ClaimPage >= 1 /\ FlushRounds >= 1 /\ StalePage >= 1

VARIABLES
    row,
    inst,
    starts,
    queued,
    running,
    recon,
    sentSeq,
    reconSeq,
    watchdogOwnsDueRows

vars == <<row, inst, starts, queued, running, recon, sentSeq, reconSeq, watchdogOwnsDueRows>>

Terminal == {"done", "failed"}

Min(S) == CHOOSE x \in S : \A y \in S : x <= y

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

Stale(r) == row[r].state = "sent" /\ ~Held(r)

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
    /\ watchdogOwnsDueRows = FALSE

Save ==
    \E r \in Rows :
        /\ row[r].state = "none"
        /\ row' = [row EXCEPT ![r].state = "pending"]
        /\ queued' = Schedule(queued, 0, 0)
        /\ UNCHANGED <<inst, starts, running, recon, sentSeq, reconSeq, watchdogOwnsDueRows>>

FlushStart ==
    \E q \in BagToSet(queued) :
        /\ q.ticks = 0
        /\ queued' = Drop(queued, q)
        /\ running' = Put(running, [pc |-> "claim", round |-> 0,
                                    claimRetry |-> q.claimRetry, held |-> {}])
        /\ UNCHANGED <<row, inst, starts, recon, sentSeq, reconSeq, watchdogOwnsDueRows>>

AfterRound(f, rest, q) ==
    IF f.round + 1 < FlushRounds
    THEN /\ running' = Put(rest, [f EXCEPT !.pc = "claim", !.round = @ + 1,
                                           !.held = {}])
         /\ queued' = q
    ELSE /\ running' = rest
         /\ queued' = Schedule(q, 0, 0)

ClaimOk ==
    \E f \in BagToSet(running) :
        /\ f.pc = "claim"
        /\ LET due == {r \in Rows : Due(r)}
               size == IF Cardinality(due) < ClaimPage
                       THEN Cardinality(due) ELSE ClaimPage
               rest == Drop(running, f)
           IN \E page \in {P \in SUBSET due : Cardinality(P) = size} :
              \E superseded \in SUBSET page :
              LET claimed == page \ superseded IN
              /\ row' = [r \in Rows |->
                    CASE r \in superseded ->
                            [row[r] EXCEPT !.state = "done", !.wait = 0]
                      [] r \in claimed ->
                            [row[r] EXCEPT !.state = "sent", !.attempts = @ + 1,
                                           !.wait = 0]
                      [] OTHER -> row[r]]
              /\ sentSeq' = sentSeq \o AsSeq(claimed)
              /\ IF claimed = {}
                   THEN /\ running' = rest
                        /\ queued' = IF size = ClaimPage
                                     THEN Schedule(queued, 0, 0) ELSE queued
                   ELSE /\ running' = Put(rest, [f EXCEPT !.pc = "dispatch",
                                                          !.held = claimed])
                        /\ UNCHANGED queued
        /\ UNCHANGED <<inst, starts, recon, reconSeq, watchdogOwnsDueRows>>

(* claim exhausts Convex's own OCC retries and throws. Nothing is written. *)
ClaimConflict ==
    \E f \in BagToSet(running) :
        /\ f.pc = "claim"
        /\ running' = Drop(running, f)
        /\ CASE ClaimFailure = "dies" ->
                  (* Before #851 the error escaped flush, and Convex does not  *)
                  (* retry a failed action.                                    *)
                  UNCHANGED <<queued, watchdogOwnsDueRows>>
             [] f.claimRetry < MaxClaimRetries ->
                  /\ queued' = Schedule(queued, f.claimRetry + 1, 0)
                  /\ UNCHANGED watchdogOwnsDueRows
             [] OTHER ->
                  /\ watchdogOwnsDueRows' = TRUE
                  /\ UNCHANGED queued
        /\ UNCHANGED <<row, inst, starts, recon, sentSeq, reconSeq>>

Dispatch ==
    \E f \in BagToSet(running) :
        /\ f.pc = "dispatch"
        /\ \E outcome \in [f.held -> {"accepted", "createdButThrew", "notCreated"}] :
           LET created == {r \in f.held : outcome[r] # "notCreated"}
               fresh == {r \in created : inst[r] = "none"}
               failed == {r \in f.held : outcome[r] # "accepted"}
               rest == Drop(running, f)
           IN /\ inst' = [r \in Rows |-> IF r \in fresh THEN "running" ELSE inst[r]]
              /\ starts' = [r \in Rows |->
                              IF r \in fresh THEN starts[r] + 1 ELSE starts[r]]
              /\ IF failed = {}
                   THEN AfterRound(f, rest, queued)
                   ELSE /\ running' = Put(rest, [f EXCEPT !.pc = "release",
                                                          !.held = failed])
                        /\ UNCHANGED queued
        /\ UNCHANGED <<row, recon, sentSeq, reconSeq, watchdogOwnsDueRows>>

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
        /\ UNCHANGED <<inst, starts, recon, watchdogOwnsDueRows>>

FlushCrash ==
    \E f \in BagToSet(running) :
        /\ f.pc = "release"
        /\ running' = Drop(running, f)
        /\ watchdogOwnsDueRows' = TRUE
        /\ UNCHANGED <<row, inst, starts, queued, recon, sentSeq, reconSeq>>

Later(q) == [q EXCEPT !.ticks = IF @ > 0 THEN @ - 1 ELSE 0]

Tick ==
    /\ \/ \E r \in Rows : row[r].state = "pending" /\ row[r].wait > 0
       \/ \E q \in BagToSet(queued) : q.ticks > 0
    /\ row' = [r \in Rows |->
                 IF row[r].state = "pending" /\ row[r].wait > 0
                 THEN [row[r] EXCEPT !.wait = @ - 1] ELSE row[r]]
    /\ queued' = BagOfAll(Later, queued)
    /\ UNCHANGED <<inst, starts, running, recon, sentSeq, reconSeq, watchdogOwnsDueRows>>

Watchdog ==
    /\ \E r \in Rows : Due(r)
    /\ InFlight < CronFlushCap
    /\ queued' = Schedule(queued, 0, 0)
    /\ UNCHANGED <<row, inst, starts, running, recon, sentSeq, reconSeq, watchdogOwnsDueRows>>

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

InstanceEnds ==
    \E r \in Rows :
        /\ inst[r] = "running"
        /\ inst' = [inst EXCEPT ![r] = "ended"]
        /\ \/ Complete(r, FALSE)
           \/ UNCHANGED <<row, queued, sentSeq, reconSeq>>
        /\ UNCHANGED <<starts, running, recon, watchdogOwnsDueRows>>

StaleList ==
    IF StaleOrder = "rotate"
    THEN SelectSeq(sentSeq, LAMBDA r : Stale(r) /\
                                       \A i \in 1..Len(reconSeq) : reconSeq[i] # r)
         \o SelectSeq(reconSeq, Stale)
    ELSE SelectSeq(sentSeq, Stale)

ReconcileList ==
    /\ recon.pc = "idle"
    /\ StaleList # <<>>
    /\ recon' = [pc |-> "check", page |-> Take(StaleList, StalePage), open |-> {}]
    /\ UNCHANGED <<row, inst, starts, queued, running, sentSeq, reconSeq, watchdogOwnsDueRows>>

ReconcileCheck ==
    /\ recon.pc = "check"
    /\ recon.page # <<>>
    /\ LET r == Head(recon.page) IN
       IF inst[r] = "running"
       THEN /\ recon' = [recon EXCEPT !.page = Tail(@), !.open = @ \cup {r}]
            /\ UNCHANGED <<row, queued, sentSeq, reconSeq>>
       ELSE /\ recon' = [recon EXCEPT !.page = Tail(@)]
            /\ Complete(r, inst[r] = "none")
    /\ UNCHANGED <<inst, starts, running, watchdogOwnsDueRows>>

ReconcileEnd ==
    /\ recon.pc = "check"
    /\ recon.page = <<>>
    /\ reconSeq' = IF StaleOrder = "rotate"
                   THEN Without(reconSeq, recon.open)
                        \o SelectSeq(sentSeq, LAMBDA r : r \in recon.open)
                   ELSE reconSeq
    /\ recon' = [pc |-> "idle", page |-> <<>>, open |-> {}]
    /\ UNCHANGED <<row, inst, starts, queued, running, sentSeq, watchdogOwnsDueRows>>

Next ==
    \/ Save \/ FlushStart
    \/ ClaimOk \/ ClaimConflict \/ Dispatch \/ Release \/ FlushCrash
    \/ InstanceEnds \/ Tick \/ Watchdog
    \/ ReconcileList \/ ReconcileCheck \/ ReconcileEnd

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

OneRunPerRow == \A r \in Rows : starts[r] <= 1

OneFlushPerRow ==
    \A r \in Rows :
        BagCardinality([f \in {g \in BagToSet(running) : r \in g.held} |->
                          running[f]]) <= 1

DeadLetterOnlyAtMax ==
    \A r \in Rows : row[r].state = "failed" => row[r].attempts >= MaxAttempts

DueRowHasFlush == watchdogOwnsDueRows \/ InFlight > 0 \/ \A r \in Rows : ~Due(r)

TerminalStays ==
    [][\A r \in Rows : row[r].state \in Terminal => row'[r].state = row[r].state]_vars

PendingIsTaken == \A r \in Rows : row[r].state = "pending" ~> row[r].state # "pending"

FinishedIsSettled ==
    \A r \in Rows : inst[r] = "ended" ~> row[r].state \in Terminal

=============================================================================
