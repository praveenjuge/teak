import { Cause, Effect } from "effect";

export const thrownBy = (cause: Cause.Cause<unknown>): unknown => {
  const error = Cause.squash(cause);
  return error instanceof Error &&
    "_tag" in error &&
    !error.message &&
    "cause" in error
    ? error.cause
    : error;
};

export const causeMessage = (cause: Cause.Cause<unknown>): string => {
  const error = thrownBy(cause);
  return error instanceof Error ? error.message : String(error);
};

/** Runs `effect` as a Promise that rejects with what was thrown (`thrownBy`). */
export const runRejectingAsThrown = <A, E>(
  effect: Effect.Effect<A, E>
): Promise<A> =>
  Effect.runPromise(
    effect.pipe(Effect.catchCause((cause) => Effect.fail(thrownBy(cause))))
  );

/**
 * Promise code not on Effect yet, failing with what it threw or rejected
 * with (`Effect.promise` would make that a defect).
 */
export const promised = <A>(run: () => PromiseLike<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (error): unknown => error,
  });
