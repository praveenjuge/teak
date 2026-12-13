import { Effect } from "effect";
import { useEffectEvent } from "react";
import { listen, useScoped } from "@/lib/scoped";

export function useWarnBeforeUnload(active: boolean, onLeave?: () => void) {
  // Reads the latest callback when the page goes, so a callback that changes
  // with every keystroke doesn't take the listeners down and up each time.
  const leave = useEffectEvent(() => onLeave?.());
  useScoped(() => {
    if (!active) {
      return Effect.void;
    }
    return Effect.all([
      listen(window, "beforeunload", (event: BeforeUnloadEvent) => {
        leave();
        event.preventDefault();
        // Older Chrome and Safari need returnValue set to show the prompt.
        event.returnValue = "";
      }),
      listen(document, "visibilitychange", () => {
        if (document.visibilityState === "hidden") {
          leave();
        }
      }),
    ]);
  }, [active]);
}
