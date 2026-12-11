import { Effect } from "effect";
import { useState } from "react";
import { listen, useScoped } from "@/lib/scoped";

export function useNetworkStatus() {
  const [isOnline, setIsOnline] = useState(() => navigator.onLine);

  useScoped(
    () =>
      Effect.all([
        listen(window, "online", () => setIsOnline(true)),
        listen(window, "offline", () => setIsOnline(false)),
      ]),
    []
  );

  return { isOnline } as const;
}
