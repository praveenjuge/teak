import { Effect, Exit } from "effect";
import { TeakApiError } from "./errors";

/** Fails with `reason()` once the signal aborts; never succeeds. */
export const aborted = <E>(signal: AbortSignal, reason: () => E) =>
  Effect.callback<never, E>((resume) => {
    const onAbort = () => resume(Effect.fail(reason()));
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    return Effect.sync(() => signal.removeEventListener("abort", onAbort));
  });

/**
 * Runs an Effect for a Promise caller: resolves with its value, or rejects
 * with the error it failed with (or the defect it died with) as it is.
 */
export const runRejecting = async <A, E>(
  effect: Effect.Effect<A, E>
): Promise<A> => {
  const exit = await Effect.runPromiseExit(effect);
  if (Exit.isSuccess(exit)) {
    return exit.value;
  }
  const failure = exit.cause.reasons.find((reason) => reason._tag === "Fail");
  if (failure) {
    throw (failure as { error: E }).error;
  }
  const defect = exit.cause.reasons.find((reason) => reason._tag === "Die");
  throw defect
    ? (defect as { defect: unknown }).defect
    : new Error("Cancelled");
};

/**
 * Runs one SDK call for a Promise caller. An abort from `signal` ends it
 * with a TIMEOUT `TeakApiError`; one aborted before the call sends nothing.
 */
export const runTeak = <A>(
  effect: Effect.Effect<A, TeakApiError>,
  signal?: AbortSignal
): Promise<A> => {
  if (signal?.aborted) {
    return Promise.reject(new TeakApiError("TIMEOUT"));
  }
  return runRejecting(
    signal
      ? Effect.raceFirst(
          effect,
          aborted(signal, () => new TeakApiError("TIMEOUT"))
        )
      : effect
  );
};
