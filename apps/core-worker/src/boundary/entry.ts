import { Cause, Effect, Logger } from "effect";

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

/** Sends one failure to error tracking; it must never reject. */
export type ReportFailure = (error: unknown) => Promise<void>;

/**
 * Reports `self`'s failure or defect once, as the error it squashes to, then
 * fails as before. An interruption alone isn't a failure and isn't reported.
 */
export const reportingFailures =
  (report: ReportFailure) =>
  <A, E, R>(self: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    self.pipe(
      Effect.tapCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Effect.promise(() =>
              report(failureOf(cause)).catch(() => undefined)
            )
      )
    );

/**
 * Runs an entry point's Effect as the Promise the Workers runtime awaits. A
 * failure rejects with the error it squashes to (the error itself, not a
 * wrapper), so the platform logs it and retries what it retries.
 */
export const runEntryPoint = <A, E>(effect: Effect.Effect<A, E>): Promise<A> =>
  Effect.runPromise(Effect.provide(effect, entryLogger));

/**
 * Logs as structured objects at the console method of their level, so
 * Workers Logs keeps an `Effect.logError`'s fields and its level. The
 * observability layer's logger replaces this once it lands.
 */
const entryLogger = Logger.layer([
  Logger.withLeveledConsole(Logger.formatStructured),
]);

/**
 * A Promise from code not on Effect yet, inside a boundary: a rejection is a
 * defect, reported and rethrown by the boundary as it was thrown.
 */
export const fromPromise = <A>(run: () => PromiseLike<A> | A) =>
  Effect.promise(() => Promise.resolve().then(run));
