import { Effect } from "effect";
import { useState } from "react";
import { after, useScoped } from "@/lib/scoped";

/**
 * `value` once it has stayed the same for `delayMs`; at once for a delay of
 * 0. The setter takes a value straight away, ahead of the delay.
 */
export function useDebouncedValue<T>(value: T, delayMs: number) {
  const [debounced, setDebounced] = useState(value);
  useScoped(
    () =>
      delayMs <= 0
        ? Effect.sync(() => setDebounced(value))
        : after(delayMs, () => setDebounced(value)),
    [delayMs, value]
  );
  return [debounced, setDebounced] as const;
}
