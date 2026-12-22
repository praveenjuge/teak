import { Effect } from "effect";
import { useRef } from "react";
import { followShortcuts, type KeyboardShortcut } from "@/lib/followShortcuts";
import { useScoped } from "@/lib/scoped";

/** Runs a React view's shortcuts while it is mounted. */
export function useKeyboardShortcuts(
  shortcuts: readonly KeyboardShortcut[],
  { enabled = true }: { enabled?: boolean } = {}
) {
  const latest = useRef(shortcuts);
  useScoped(
    () =>
      Effect.sync(() => {
        latest.current = shortcuts;
      }),
    [shortcuts]
  );
  useScoped(
    () => (enabled ? followShortcuts(() => latest.current) : Effect.void),
    [enabled]
  );
}
