import {
  WorkflowEntrypoint,
  type WorkflowEvent,
  type WorkflowStep,
} from "cloudflare:workers";
import { gatedEnv } from "../deletionGate";
import { runCardProcessing } from "./cardProcessing/run";
import { runExport } from "./export/run";
import { runImport } from "./import/run";
import type { BackgroundEnv, Steps, WorkflowRun } from "./runtime";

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

export class CardProcessingWorkflow extends WorkflowEntrypoint<BackgroundEnv> {
  run(event: Readonly<WorkflowEvent<unknown>>, step: WorkflowStep) {
    return runCardProcessing(toRun(this.env, event as never, step));
  }
}

export class ExportWorkflow extends WorkflowEntrypoint<BackgroundEnv> {
  run(event: Readonly<WorkflowEvent<unknown>>, step: WorkflowStep) {
    return runExport(toRun(this.env, event as never, step));
  }
}

export class ImportWorkflow extends WorkflowEntrypoint<BackgroundEnv> {
  run(event: Readonly<WorkflowEvent<unknown>>, step: WorkflowStep) {
    return runImport(toRun(this.env, event as never, step));
  }
}
