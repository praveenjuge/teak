import { Effect } from "effect";
import { useRef, useState } from "react";
import { fire } from "@/lib/scoped";

/**
 * Runs `action` from a handler at most once at a time: a call while one is
 * running is ignored. `isPending` shows while it runs, failed or not.
 */
export function useSingleFlight<Args extends unknown[], E>(
  action: (...args: Args) => Effect.Effect<void, E>
): [run: (...args: Args) => void, isPending: boolean] {
  const runningRef = useRef<boolean>(false);
  const [isPending, setIsPending] = useState(false);
  const run = (...args: Args) => {
    if (runningRef.current) {
      return;
    }
    runningRef.current = true;
    setIsPending(true);
    fire(
      Effect.suspend(() => action(...args)).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            runningRef.current = false;
            setIsPending(false);
          })
        )
      )
    );
  };
  return [run, isPending];
}
