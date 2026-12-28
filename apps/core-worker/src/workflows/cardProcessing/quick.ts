import { WORKFLOW_INSTANCE_MISSING } from "@teak/shared/files/cardProcessing";
import { type Cause, Effect, Schedule } from "effect";
import { failureOf } from "../../boundary/entry";
import { errorMessage } from "../../errors";
import type { QuickCardRun } from "../dispatch";
import { isSuperseded } from "../errors";
import type { BackgroundEnv } from "../runtime";
import { call, onceEffectSteps, type WorkflowServices } from "../step";
import { flushingBesideSteps } from "../telemetry";
import type { CardProcessingDeps } from "./context";
import { cardJob, processCard } from "./run";

// Text cards without a Workflow. A Workflow writes down each step so a long
// run can pick up where it stopped, which takes longer than a short text
// card's own work. Such a card gets one try here, straight after its vault
// sends it. One this can't finish (AI was busy, time ran out) goes back in the
// vault's outbox, whose next try is a Workflow; a run lost with its isolate is
// found there by the clock.

/** Below the 30 seconds a Worker keeps running after it has answered. */
const QUICK_TIMEOUT_MS = 20_000;

export const runQuickCard = (
  env: BackgroundEnv,
  { instanceId, params }: QuickCardRun,
  overrides: Partial<CardProcessingDeps> = {}
): Effect.Effect<void, never, WorkflowServices> => {
  const job = cardJob({ env, params }, overrides);
  const report = (
    args: { status: "complete" } | { error: string; status: "errored" }
  ) =>
    call(() => job.deps.backend.completeDispatch({ instanceId, ...args })).pipe(
      Effect.retry({ schedule: Schedule.spaced("1 second"), times: 2 }),
      Effect.catch((error) =>
        Effect.logError("[cardProcessing] quick run report failed", {
          error: error.message,
        })
      ),
      Effect.asVoid
    );
  return processCard(job, onceEffectSteps, {}).pipe(
    Effect.timeout(QUICK_TIMEOUT_MS),
    Effect.asVoid,
    Effect.catchIf(isSuperseded, () => Effect.void),
    Effect.matchCauseEffect({
      onFailure: (cause: Cause.Cause<unknown>) =>
        Effect.logInfo("[cardProcessing] quick run handed to a workflow", {
          reason: errorMessage(failureOf(cause)),
        }).pipe(
          Effect.andThen(
            report({ error: WORKFLOW_INSTANCE_MISSING, status: "errored" })
          )
        ),
      onSuccess: () => report({ status: "complete" }),
    }),
    flushingBesideSteps,
    Effect.annotateLogs({ instanceId }),
    Effect.withSpan("quick card run")
  );
};
