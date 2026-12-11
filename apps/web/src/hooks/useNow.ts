import { Clock, Effect } from "effect";
import { useState } from "react";
import { every as everyMillis, useScoped } from "@/lib/scoped";

// setTimeout runs a longer delay at once, so a far deadline waits in steps.
const MAX_TIMEOUT_MS = 2_147_483_647;

export function nextDeadline(
  deadlines: readonly (number | null | undefined)[],
  now: number
): number | null {
  let next: number | null = null;
  for (const deadline of deadlines) {
    if (
      typeof deadline === "number" &&
      deadline > now &&
      (next === null || deadline < next)
    ) {
      next = deadline;
    }
  }
  return next;
}

export function useNow({
  every,
  until = [],
}: {
  every?: number;
  until?: readonly (number | null | undefined)[];
}): number {
  const [now, setNow] = useState(() => Date.now());

  useScoped(
    () =>
      every === undefined
        ? Effect.void
        : everyMillis(every, () => setNow(Date.now())),
    [every]
  );

  const next = nextDeadline(until, now);
  // A timer can fire before the clock reaches the deadline (it ran early, or
  // the clock was set back), so wait again until it really has passed.
  useScoped(() => {
    if (next === null) {
      return Effect.void;
    }
    const passed = Effect.gen(function* () {
      const current = yield* Clock.currentTimeMillis;
      if (current <= next) {
        yield* Effect.sleep(
          Math.min(MAX_TIMEOUT_MS, Math.max(0, next - current) + 1)
        );
        return yield* Effect.fail("early" as const);
      }
      return current;
    });
    return passed.pipe(
      Effect.eventually,
      Effect.flatMap((current) => Effect.sync(() => setNow(current))),
      Effect.forkScoped
    );
  }, [next]);

  return now;
}
