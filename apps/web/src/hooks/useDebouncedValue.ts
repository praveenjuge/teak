import { Effect } from "effect";
import { useState } from "react";
import { after, useScoped } from "@/lib/scoped";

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
