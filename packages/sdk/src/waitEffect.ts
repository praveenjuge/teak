import { Duration, Effect } from "effect";
import { TeakApiError } from "./errors";
import { DEFAULT_WAIT_TIMEOUT_MS } from "./waitDefaults";

export { DEFAULT_WAIT_TIMEOUT_MS } from "./waitDefaults";

/** How an Effect waits: `WaitOptions` without the signal (interrupt instead). */
export interface WaitEffectOptions<T, E = TeakApiError> {
  intervalMs?: number;
  onProgress?: (value: T) => void;
  /** The error to fail with at the deadline; a TIMEOUT `TeakApiError` by default. */
  timedOut?: () => E;
  timeoutMs?: number;
}

const FIRST_POLL_MS = 250;
const MAX_POLL_MS = 3000;

const stoppedWaiting = () =>
  new TeakApiError("TIMEOUT", "Stopped waiting; the work keeps going in Teak.");

/**
 * Reads with `refresh` until `running` says the work is over, backing off
 * between reads, and fails at the timeout so no wait runs forever. Succeeds
 * with the last value read. The deadline covers `start` and every read, so
 * one slow request can't stretch it.
 */
export const waitForEffect = <T, E, R, E2 = TeakApiError>(
  start: Effect.Effect<T, E, R>,
  poll: {
    refresh: (value: T) => Effect.Effect<T, E, R>;
    running: (value: T) => boolean;
  } & WaitEffectOptions<T, E2>
): Effect.Effect<T, E | E2, R> =>
  Effect.gen(function* () {
    let value = yield* start;
    let wait = poll.intervalMs ?? FIRST_POLL_MS;
    while (poll.running(value)) {
      poll.onProgress?.(value);
      yield* Effect.sleep(Duration.millis(wait));
      wait = poll.intervalMs ?? Math.min(wait * 2, MAX_POLL_MS);
      value = yield* poll.refresh(value);
    }
    return value;
  }).pipe(
    Effect.timeoutOrElse({
      duration: Duration.millis(
        Math.max(0, poll.timeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS)
      ),
      orElse: () =>
        Effect.fail(
          (poll.timedOut ?? (stoppedWaiting as unknown as () => E2))()
        ),
    })
  );
