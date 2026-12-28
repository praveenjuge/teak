import { NonRetryableError } from "cloudflare:workflows";
import { type Cause, Data, Effect } from "effect";
import { tryCall } from "../boundary/call";
import { failureOf } from "../boundary/entry";
import { errorMessage } from "../errors";
import { observabilityLayer, type TeakConfig } from "../services";
import { withCurrentNames } from "./oldNames";
import type { StepConfig, StepContext, Steps } from "./runtime";

// A workflow step's boundary. `effectSteps` runs every step body as an
// Effect inside `step.do` on the run's services and turns its outcome into
// what Workflows keeps: the value, or a thrown Error. Only an error's
// message crosses a step, so a failure rejects with the error a binding or
// Promise threw (`failureOf`), whose message the run's code reads
// (`supersededReason`, `decodeStepError`), and `StepNonRetryable` becomes
// Cloudflare's `NonRetryableError`, which ends the step without retries.

/** The step can never succeed: Workflows stops retrying it. */
export class StepNonRetryable extends Data.TaggedError("StepNonRetryable")<{
  readonly message: string;
}> {}

export type WorkflowServices = TeakConfig;

/**
 * The error a failed step body throws into Workflows: `NonRetryableError`
 * for `StepNonRetryable`, otherwise what the body's binding or Promise threw.
 */
const thrownByStep = (error: unknown): unknown =>
  error instanceof StepNonRetryable
    ? new NonRetryableError(error.message)
    : error;

/**
 * Runs `effect` in a workflow, outside any step or inside one, with the
 * Worker's observability. Rejects with what the module comment says.
 */
export const runInWorkflow = <A, E>(
  env: object,
  effect: Effect.Effect<A, E, WorkflowServices>
): Promise<A> =>
  Effect.runPromise(
    effect.pipe(
      Effect.catchCause((cause) =>
        Effect.failSync(() => thrownByStep(failureOf(cause)))
      ),
      Effect.provide(observabilityLayer(env))
    )
  );

/**
 * A call to a Promise API that isn't on Effect yet (a vault RPC, a fetcher,
 * a telemetry client) failed. Its message is the cause's, so the run's
 * message checks (`supersededReason`, `decodeStepError`) read it as before,
 * and a step rejects with the cause itself (`failureOf`).
 */
export class StepCallFailed extends Data.TaggedError("StepCallFailed")<{
  readonly cause: unknown;
}> {
  override get message(): string {
    return errorMessage(this.cause);
  }
}

export const call = <T>(
  run: () => PromiseLike<T> | T
): Effect.Effect<T, StepCallFailed> =>
  tryCall({
    try: run,
    catch: (cause) => new StepCallFailed({ cause }),
  });

/** Each method of a Promise API (a vault's RPC target) as an Effect. */
export type Effectful<T> = {
  readonly [K in keyof T]: T[K] extends (...args: infer A) => infer R
    ? (...args: A) => Effect.Effect<Awaited<R>, StepCallFailed>
    : never;
};

export const effectful = <T extends object>(api: T): Effectful<T> =>
  new Proxy({} as Effectful<T>, {
    get:
      (_target, method) =>
      (...args: unknown[]) =>
        call(() =>
          Reflect.apply(
            (api as Record<PropertyKey, (...params: unknown[]) => unknown>)[
              method
            ] as (...params: unknown[]) => unknown,
            api,
            args
          )
        ),
  });

export const causeOf = (error: unknown): unknown => {
  let current = error;
  while (
    typeof current === "object" &&
    current !== null &&
    "_tag" in current &&
    "cause" in current &&
    current.cause !== undefined
  ) {
    current = current.cause;
  }
  return current;
};

export class StepFailed extends Data.TaggedError("StepFailed")<{
  readonly message: string;
}> {}

/** The failure can never succeed on another try. */
export const isNonRetryable = (failure: unknown): boolean => {
  if (failure instanceof StepNonRetryable) {
    return true;
  }
  const error = causeOf(failure);
  return error instanceof Error && error.name === "NonRetryableError";
};

export interface EffectSteps {
  /**
   * One durable step named `name` (durable history: never renamed). Its
   * value, or a `StepCallFailed` carrying what Workflows threw after the
   * step's last try.
   */
  readonly run: <T, E>(
    name: string,
    config: StepConfig,
    body: (ctx: StepContext) => Effect.Effect<T, E, WorkflowServices>
  ) => Effect.Effect<T, StepCallFailed, WorkflowServices>;
}

const stepThrown = <E>(cause: Cause.Cause<E>) => thrownByStep(failureOf(cause));

export const effectSteps = (step: Steps): EffectSteps => ({
  run: (name, config, body) =>
    Effect.flatMap(Effect.context<WorkflowServices>(), (services) =>
      call(() =>
        step.do(name, config, (ctx) =>
          Effect.runPromiseWith(services)(
            body(ctx).pipe(
              Effect.catchCause((cause) =>
                Effect.failSync(() => stepThrown(cause))
              ),
              Effect.annotateLogs({
                "workflow.step": name,
                attempt: ctx.attempt,
              }),
              Effect.withSpan(`step ${name}`)
            )
          )
        )
      ).pipe(Effect.map(withCurrentNames))
    ),
});

/** Runs each step once, in place: a failed one fails the run (`runQuickCard`). */
export const onceEffectSteps: EffectSteps = {
  run: (name, _config, body) =>
    body({ attempt: 1 }).pipe(
      Effect.catchCause((cause) =>
        Effect.fail(new StepCallFailed({ cause: stepThrown(cause) }))
      ),
      Effect.annotateLogs({ "workflow.step": name }),
      Effect.withSpan(`step ${name}`)
    ),
};
