import { Cause, Effect } from "effect";
import {
  type Bindings,
  type BindingsEnv,
  bindingsLayer,
  observabilityLayer,
  type TeakConfig,
} from "../services";

// Every way into the Worker (fetch, queue, scheduled, email, a Hono route,
// a workflow step, a `CORE` op) runs one Effect and leaves Effect here,
// once. Code under a boundary fails with typed errors and never catches to
// rethrow; the boundary turns the outcome into the platform's answer.

/**
 * The error a failed Effect stands for: what it squashes to, or, for a
 * tagged error that wraps what a binding or Promise threw (`{ _tag, cause }`,
 * as `VaultCallFailed` or `UnknownError`), that thrown error. Reports and
 * logs then name the real failure, as they did before Effect.
 */
export const failureOf = (cause: Cause.Cause<unknown>): unknown => {
  const error = Cause.squash(cause);
  if (
    typeof error === "object" &&
    error !== null &&
    "_tag" in error &&
    "cause" in error &&
    error.cause !== undefined
  ) {
    return error.cause;
  }
  return error;
};

/** One invocation of the Worker: its `env` and what outlives the answer. */
export interface Invocation {
  readonly ctx: { waitUntil: (promise: Promise<unknown>) => void };
  readonly env: BindingsEnv;
}

/**
 * Runs an entry point's Effect as the Promise the Workers runtime awaits,
 * with the invocation's binding services and observability (logger,
 * tracer, config, and the error reporter, whose sends the invocation waits
 * for). A failure or defect is reported once (`withErrorReporting`), and
 * the Promise rejects with the error it squashes to, so Workers logs it and
 * retries what it retries.
 */
export const runEntryPoint = <A, E>(
  { ctx, env }: Invocation,
  effect: Effect.Effect<A, E, Bindings | TeakConfig>
): Promise<A> =>
  Effect.runPromise(
    effect.pipe(
      Effect.withErrorReporting,
      Effect.provide(
        observabilityLayer(env, (promise) => ctx.waitUntil(promise))
      ),
      Effect.provide(bindingsLayer(env))
    )
  );

/**
 * A Promise from code not on Effect yet, inside a boundary: a rejection is a
 * defect, reported and rethrown by the boundary as it was thrown.
 */
export const fromPromise = <A>(run: () => PromiseLike<A> | A) =>
  Effect.promise(() => Promise.resolve().then(run));
