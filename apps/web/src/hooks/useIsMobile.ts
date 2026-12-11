import { Effect } from "effect";
import { useState } from "react";
import { listen, useScoped } from "@/lib/scoped";

export const MOBILE_BREAKPOINT = 768;

export function useIsMobile() {
  const [isMobile, setIsMobile] = useState<boolean | undefined>(undefined);

  // Read after mount, so the server's render and hydration agree.
  useScoped(() => {
    const update = () => setIsMobile(window.innerWidth < MOBILE_BREAKPOINT);
    return listen(
      window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT - 1}px)`),
      "change",
      update
    ).pipe(Effect.tap(Effect.sync(update)));
  }, []);

  return !!isMobile;
}
