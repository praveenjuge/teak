import { Duration, Effect, Schedule } from "effect";

export interface RetryPolicy {
  /** Tries in all, the first included. */
  attempts: number;
  /** The wait after failed try `attempt` (1-based). */
  delayMs: (attempt: number) => number;
  isRetryable: (error: unknown) => boolean;
}

/**
 * `run` as an Effect that retries by `policy`: it fails with the error `run`
 * rejected with, untouched, so callers can still match on it.
 */
export const retrying = <T>(
  run: (attempt: number) => Promise<T>,
  policy: RetryPolicy
): Effect.Effect<T, unknown> =>
  // Suspended so each run of the Effect counts its tries from 1 again.
  Effect.suspend(() => {
    let attempt = 0;
    return Effect.tryPromise({
      // Like `await run()`: a value or a synchronous throw counts too, as
      // when `r2Retry` wraps a binding method that answers without a Promise.
      try: () => {
        attempt += 1;
        const tried = attempt;
        return Promise.resolve().then(() => run(tried));
      },
      catch: (error) => error,
    }).pipe(
      Effect.retry({
        while: policy.isRetryable,
        schedule: Schedule.recurs(policy.attempts - 1).pipe(
          Schedule.modifyDelay(({ attempt: failed }) =>
            Effect.succeed(Duration.millis(policy.delayMs(failed)))
          )
        ),
      })
    );
  });

/**
 * Runs `run` until it succeeds, throws an error `isRetryable` refuses, or
 * has used every attempt; the last error is thrown as it was.
 */
export const withRetries = <T>(
  run: (attempt: number) => Promise<T>,
  policy: RetryPolicy
): Promise<T> => Effect.runPromise(retrying(run, policy));
