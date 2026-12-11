import {
  WorkflowEntrypoint,
  type WorkflowEvent,
  type WorkflowStep,
} from "cloudflare:workers";
import { Effect } from "effect";
import { gatedEnv } from "../deletionGate";
import { runCardProcessing } from "./cardProcessing/run";
import { runExport } from "./export/run";
import { runImport } from "./import/run";
import type { BackgroundEnv, Steps, WorkflowRun } from "./runtime";
import { runInWorkflow, type WorkflowServices } from "./step";

/**
 * A workflow run's env has its bucket gated once, here: every write a run
 * makes goes through the deletion gate, whichever code makes it.
 */
const toRun = <Params>(
  env: BackgroundEnv,
  event: Readonly<WorkflowEvent<Params>>,
  step: WorkflowStep
): WorkflowRun<Params> => ({
  env: gatedEnv(env),
  instanceId: event.instanceId,
  params: event.payload as WorkflowRun<Params>["params"],
  step: step as unknown as Steps,
});

/**
 * A workflow run's boundary: the run as one Effect with the Worker's
 * observability, its logs carrying the instance ID, under one span. It
 * fails as the run threw, which is how Workflows records it.
 */
const runWorkflow = <Params, Result>(
  workflow: string,
  env: BackgroundEnv,
  event: Readonly<WorkflowEvent<unknown>>,
  step: WorkflowStep,
  run: (
    workflowRun: WorkflowRun<Params>
  ) => Effect.Effect<Result, unknown, WorkflowServices>
): Promise<Result> =>
  runInWorkflow(
    env,
    Effect.suspend(() => run(toRun(env, event as never, step))).pipe(
      Effect.annotateLogs({ instanceId: event.instanceId, workflow }),
      Effect.withSpan(`workflow ${workflow}`)
    )
  );

export class CardProcessingWorkflow extends WorkflowEntrypoint<BackgroundEnv> {
  run(event: Readonly<WorkflowEvent<unknown>>, step: WorkflowStep) {
    return runWorkflow(
      "card-processing",
      this.env,
      event,
      step,
      runCardProcessing
    );
  }
}

export class ExportWorkflow extends WorkflowEntrypoint<BackgroundEnv> {
  run(event: Readonly<WorkflowEvent<unknown>>, step: WorkflowStep) {
    return runWorkflow("export", this.env, event, step, runExport);
  }
}

export class ImportWorkflow extends WorkflowEntrypoint<BackgroundEnv> {
  run(event: Readonly<WorkflowEvent<unknown>>, step: WorkflowStep) {
    return runWorkflow("import", this.env, event, step, runImport);
  }
}
