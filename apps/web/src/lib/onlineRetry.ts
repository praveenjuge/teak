import { Duration, Effect, Schedule } from "effect";

const online = Effect.callback<void>((resume) => {
  const wake = () => resume(Effect.void);
  window.addEventListener("online", wake, { once: true });
  return Effect.sync(() => window.removeEventListener("online", wake));
});

// A network change wakes a sleeping retry. Losing the race or interrupting
// the caller releases both the listener and the timer.
export const onlineRetry = Schedule.exponential(1000).pipe(
  Schedule.modifyDelay(({ duration }) =>
    typeof window === "undefined"
      ? Effect.never
      : Effect.raceFirst(
          online,
          Effect.sleep(Duration.min(duration, Duration.seconds(30)))
        ).pipe(Effect.as(0))
  )
);
