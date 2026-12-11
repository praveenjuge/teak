import { useEffect } from "react";
import { appAccessToken } from "@/lib/appApi";
import { setLiveLibrary } from "@/lib/appQueryClient";
import { useAppStore } from "@/lib/appStore";
import { appApiBase } from "@/lib/public-env";

/**
 * Follows the signed-in account's library over a WebSocket, so what changes
 * elsewhere (processing, the extension, another tab) shows at once. Its code
 * loads on its own after the page.
 */
export function LiveLibrary() {
  const store = useAppStore();
  useEffect(() => {
    const apiBase = appApiBase();
    if (!apiBase || typeof WebSocket === "undefined") {
      return;
    }
    let stop: (() => void) | undefined;
    let cancelled = false;
    import("@/lib/liveLibrary")
      .then(({ startLiveLibrary }) => {
        if (!cancelled) {
          stop = startLiveLibrary(store, {
            apiBase,
            onLive: setLiveLibrary,
            token: appAccessToken,
          });
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [store]);
  return null;
}
