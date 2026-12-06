import { useEffect, useState } from "react";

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

  useEffect(() => {
    if (every === undefined) {
      return;
    }
    const timer = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(timer);
  }, [every]);

  const next = nextDeadline(until, now);
  useEffect(() => {
    if (next === null) {
      return;
    }
    // A timer can fire before the clock reaches the deadline (it ran early,
    // or the clock was set back), so wait again until it really has passed.
    let timer: ReturnType<typeof setTimeout>;
    const wait = () => {
      timer = setTimeout(
        () => {
          const current = Date.now();
          if (current > next) {
            setNow(current);
          } else {
            wait();
          }
        },
        Math.min(MAX_TIMEOUT_MS, Math.max(0, next - Date.now()) + 1)
      );
    };
    wait();
    return () => clearTimeout(timer);
  }, [next]);

  return now;
}
