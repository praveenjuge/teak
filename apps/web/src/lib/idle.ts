import { Effect } from "effect";

/**
 * Waits until the browser is idle, `timeout` milliseconds at most.
 * Interrupting it stops the wait.
 */
export const idle = (timeout = 2000): Effect.Effect<void> =>
  Effect.suspend(() =>
    // Older Safari has no requestIdleCallback.
    typeof window.requestIdleCallback === "function"
      ? Effect.callback<void>((resume) => {
          const handle = window.requestIdleCallback(() => resume(Effect.void), {
            timeout,
          });
          return Effect.sync(() => window.cancelIdleCallback(handle));
        })
      : Effect.sleep(Math.min(timeout, 200))
  );
