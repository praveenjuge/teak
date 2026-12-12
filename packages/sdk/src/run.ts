import { Cause, Effect, Predicate } from "effect";
import { TeakApiError } from "./errors";

/** Fails with `reason()` once the signal aborts; never succeeds. */
const aborted = <E>(signal: AbortSignal, reason: () => E) =>
  Effect.callback<never, E>((resume) => {
    const onAbort = () => resume(Effect.fail(reason()));
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    return Effect.sync(() => signal.removeEventListener("abort", onAbort));
  });

/** Consumer callbacks may return a plain value, throw, or reject asynchronously. */
export const callbackResult = <T>(read: () => T | Promise<T>) =>
  Effect.suspend((): Effect.Effect<T> => {
    const value = read();
    return Predicate.isPromiseLike(value)
      ? Effect.promise(() => value)
      : Effect.succeed(value);
  });

/** Keep the original rejection and never start a call whose signal already fired. */
export const waiting = <A, E>(
  effect: Effect.Effect<A, E>,
  signal?: AbortSignal,
  reason: () => unknown = () => signal?.reason
): Promise<A> => {
  if (signal?.aborted) {
    return Effect.runPromise(Effect.fail(reason()));
  }
  const task = signal
    ? Effect.raceFirst(effect, aborted(signal, reason))
    : effect;
  return Effect.runPromise(
    task.pipe(
      Effect.catchCauseIf(Cause.hasInterruptsOnly, () =>
        Effect.die(new Error("Cancelled"))
      )
    )
  );
};

/** An abort of a single request is a TIMEOUT for SDK callers. */
export const runTeak = <A>(
  effect: Effect.Effect<A, TeakApiError>,
  signal?: AbortSignal
): Promise<A> => waiting(effect, signal, () => new TeakApiError("TIMEOUT"));
