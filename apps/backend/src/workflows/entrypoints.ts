import {
  WorkflowEntrypoint,
  type WorkflowEvent,
  type WorkflowStep,
} from "cloudflare:workers";
import { Effect } from "effect";
import { gatedEnv } from "../deletionGate/deletionGate";
import { takeIsolateStart } from "../startup/isolate";
import { runCardProcessing } from "./cardProcessing/run";
import { runExport } from "./export/run";
import { runImport } from "./import/run";
import type { BackgroundEnv, Steps, WorkflowRun } from "./runtime";
import { runInWorkflow, type WorkflowServices } from "./step";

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
    Effect.suspend(() => {
      takeIsolateStart();
      return run(toRun(env, event as never, step));
    }).pipe(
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
