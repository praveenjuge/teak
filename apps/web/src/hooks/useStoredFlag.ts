import { Option } from "effect";
import { useCallback, useState } from "react";
import { Flag, readNow, storedKey, writeNow } from "@/lib/storage";

export function useStoredFlag(
  key: string,
  fallback = false
): [boolean, (next: boolean | ((current: boolean) => boolean)) => void] {
  const [value, setValue] = useState(() =>
    Option.getOrElse(readNow(storedKey("local", key, Flag)), () => fallback)
  );
  const update = useCallback(
    (next: boolean | ((current: boolean) => boolean)) => {
      setValue((current) => {
        const resolved = typeof next === "function" ? next(current) : next;
        // Private windows and blocked storage keep it for this visit only.
        writeNow(storedKey("local", key, Flag), resolved);
        return resolved;
      });
    },
    [key]
  );
  return [value, update];
}
