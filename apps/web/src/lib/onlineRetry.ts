import { Duration, Effect, Schedule } from "effect";
import { heard } from "./scoped";

// A network change wakes a sleeping retry. Losing the race or interrupting
// the caller releases both the listener and the timer.
export const onlineRetry = Schedule.exponential(1000).pipe(
  Schedule.modifyDelay(({ duration }) =>
    typeof window === "undefined"
      ? Effect.never
      : Effect.raceFirst(
          heard(window, "online"),
          Effect.sleep(Duration.min(duration, Duration.seconds(30)))
        ).pipe(Effect.as(0))
  )
);
