import { Cause, Effect, Exit } from "effect";

/**
 * The error a failure stands for: a tagged error that only wraps what a
 * binding threw (`GlobalDatabaseFailed`, ...) stands for that.
 */
export const thrownBy = (cause: Cause.Cause<unknown>): unknown => {
  const error = Cause.squash(cause);
  return error instanceof Error &&
    "_tag" in error &&
    !error.message &&
    "cause" in error
    ? error.cause
    : error;
};

/** What failed, as one line for a log: the error's message or the value. */
export const causeMessage = (cause: Cause.Cause<unknown>): string => {
  const error = thrownBy(cause);
  return error instanceof Error ? error.message : String(error);
};

/** Runs `effect` as a Promise that rejects with what was thrown (`thrownBy`). */
export const runRejectingAsThrown = <A, E>(
  effect: Effect.Effect<A, E>
): Promise<A> =>
  Effect.runPromiseExit(effect).then((exit) => {
    if (Exit.isSuccess(exit)) {
      return exit.value;
    }
    throw thrownBy(exit.cause);
  });

/**
 * Promise code not on Effect yet, failing with what it threw or rejected
 * with (`Effect.promise` would make that a defect).
 */
export const promised = <A>(run: () => PromiseLike<A>) =>
  Effect.tryPromise({
    try: () => Promise.resolve().then(run),
    catch: (error): unknown => error,
  });
