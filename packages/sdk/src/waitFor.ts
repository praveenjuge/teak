import { callbackResult, waiting } from "./run";
import { waitForEffect } from "./waitEffect";

export { DEFAULT_WAIT_TIMEOUT_MS } from "./waitDefaults";

export interface WaitOptions<T> {
  /** A fixed time between reads; by default 250 ms, doubling up to 3 s. */
  intervalMs?: number;
  /** Called with each value read while the work still runs. */
  onProgress?: (value: T) => void;
  /** Stops the wait early; it rejects with the signal's reason. */
  signal?: AbortSignal;
  /** The error to raise at the deadline; a TIMEOUT `TeakApiError` by default. */
  timedOut?: () => Error;
  /** How long to wait in all; 10 minutes by default. */
  timeoutMs?: number;
}

/**
 * Reads `refresh` until `running` says the work is over, backing off between
 * reads, and gives up at the timeout so no wait runs forever. Returns the
 * last value read. `start` may be the first read still in flight; the
 * deadline and the signal cover it like every later read.
 */
export const waitFor = <T>(
  start: T | Promise<T>,
  poll: {
    refresh: (value: T) => Promise<T>;
    running: (value: T) => boolean;
  } & WaitOptions<T>
): Promise<T> => {
  const { signal, ...options } = poll;
  return waiting(
    waitForEffect(
      callbackResult(() => start),
      {
        ...options,
        refresh: (value) => callbackResult(() => poll.refresh(value)),
      }
    ),
    signal
  );
};
