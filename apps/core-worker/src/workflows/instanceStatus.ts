import { WORKFLOW_INSTANCE_MISSING } from "@teak/shared/files/cardProcessing";
import { Effect } from "effect";
import { errorMessage } from "../errors";

type InstanceState = InstanceStatus["status"];

const FINISHED: ReadonlySet<InstanceState> = new Set([
  "complete",
  "errored",
  "terminated",
]);

/**
 * The instance has stopped for good. Every other state, `unknown` included,
 * may still run, so a caller that must wait for a run to stop keeps waiting.
 */
export const isFinishedState = (state: InstanceState): boolean =>
  FINISHED.has(state);

/** Workflows' `get` throws for an ID it has no instance for. */
export const isMissingInstance = (error: unknown): boolean =>
  /not[\s._-]?found|does not exist/iu.test(errorMessage(error));

/** The instance's status, or null when Workflows has no such instance. */
const readInstanceStatus = (binding: Workflow, instanceId: string) =>
  Effect.tryPromise(() => binding.get(instanceId)).pipe(
    Effect.catchIf(
      (error) => isMissingInstance(error.cause),
      () => Effect.succeed(null)
    ),
    Effect.flatMap((instance) =>
      instance
        ? Effect.tryPromise(() => instance.status())
        : Effect.succeed(null)
    )
  );

/** How a run ended, or that it still runs. */
export type Ending =
  | { error: string; status: "errored" }
  | { status: "complete" }
  | { status: "running" };

export const instanceEnding = Effect.fnUntraced(function* (
  binding: Workflow,
  instanceId: string
) {
  const instance = yield* readInstanceStatus(binding, instanceId);
  if (!instance) {
    return { error: WORKFLOW_INSTANCE_MISSING, status: "errored" as const };
  }
  const { error, status } = instance;
  if (!isFinishedState(status)) {
    return { status: "running" as const };
  }
  return status === "complete"
    ? { status: "complete" as const }
    : {
        error: (error?.message || status).slice(0, 300),
        status: "errored" as const,
      };
});
export const endingOf = (
  binding: Workflow,
  instanceId: string
): Promise<Ending> =>
  Effect.runPromise(
    instanceEnding(binding, instanceId).pipe(
      Effect.mapError((error) => error.cause)
    )
  );
