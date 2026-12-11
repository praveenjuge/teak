import { NonRetryableError } from "cloudflare:workflows";
import { Data, Effect } from "effect";
import { failureOf, fromPromise } from "../boundary/entry";
import { observabilityLayer, type TeakConfig } from "../services";
import type { StepConfig, StepContext, Steps } from "./runtime";

// A workflow step's boundary. `observedSteps` runs every step body as an
// Effect inside `step.do` with the Worker's observability and turns its outcome
// into what Workflows keeps: the value, or a thrown Error. Only an error's
// message crosses a step, so a failure rejects with the error a binding or
// Promise threw (`failureOf`), whose message the run's code reads
// (`supersededReason`, `decodeStepError`), and `StepNonRetryable` becomes
// Cloudflare's `NonRetryableError`, which ends the step without retries.

/** The step can never succeed: Workflows stops retrying it. */
export class StepNonRetryable extends Data.TaggedError("StepNonRetryable")<{
  readonly message: string;
}> {}

/** What a workflow's Effects may use: config, logs, spans, error reports. */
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
 * A run's steps, each one an Effect boundary: its body runs under a
 * `step <name>` span with the step's name and attempt on every log, and a
 * failure rejects with what the body threw, as {@link runInWorkflow} says.
 * Names, configs and values pass to Workflows unchanged.
 */
export const observedSteps = (step: Steps, env: object): Steps => {
  const observed =
    <T>(name: string, callback: (ctx: StepContext) => Promise<T>) =>
    (ctx: StepContext): Promise<T> =>
      runInWorkflow(
        env,
        fromPromise(() => callback(ctx)).pipe(
          Effect.annotateLogs({ "workflow.step": name, attempt: ctx.attempt }),
          Effect.withSpan(`step ${name}`)
        )
      );
  function stepDo<T>(
    name: string,
    callback: (ctx: StepContext) => Promise<T>
  ): Promise<T>;
  function stepDo<T>(
    name: string,
    config: StepConfig,
    callback: (ctx: StepContext) => Promise<T>
  ): Promise<T>;
  function stepDo<T>(
    name: string,
    configOrCallback: StepConfig | ((ctx: StepContext) => Promise<T>),
    maybeCallback?: (ctx: StepContext) => Promise<T>
  ): Promise<T> {
    if (typeof configOrCallback === "function") {
      return step.do(name, observed(name, configOrCallback));
    }
    if (!maybeCallback) {
      throw new TypeError(`step "${name}" has no body`);
    }
    return step.do(name, configOrCallback, observed(name, maybeCallback));
  }
  return { do: stepDo, sleep: (name, duration) => step.sleep(name, duration) };
};
