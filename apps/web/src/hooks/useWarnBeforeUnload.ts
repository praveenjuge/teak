import { Effect } from "effect";
import { useEffectEvent } from "react";
import { listen, useScoped } from "@/lib/scoped";

/**
 * While `active`, asks before the tab closes or reloads. `onLeave` runs as
 * the prompt opens, so the pending write is on its way whichever button the
 * user picks, and when the tab is hidden, the last moment a phone that
 * discards the tab without a prompt still lets it run.
 */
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
