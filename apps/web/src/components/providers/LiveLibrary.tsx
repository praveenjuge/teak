import { Effect } from "effect";
import { appAccessToken } from "@/lib/appApi";
import { setLiveLibrary } from "@/lib/appQueryClient";
import { useAppStore } from "@/lib/appStore";
import { appApiBase } from "@/lib/public-env";
import { useScoped } from "@/lib/scoped";

/**
 * Follows the signed-in account's library over a WebSocket, so what changes
 * elsewhere (processing, the extension, another tab) shows at once. Its code
 * loads on its own after the page.
 */
export function LiveLibrary() {
  const store = useAppStore();
  useScoped(() => {
    const apiBase = appApiBase();
    if (!apiBase || typeof WebSocket === "undefined") {
      return Effect.void;
    }
    return Effect.tryPromise(() => import("@/lib/liveLibrary")).pipe(
      Effect.flatMap(({ startLiveLibrary }) =>
        Effect.acquireRelease(
          Effect.sync(() =>
            startLiveLibrary(store, {
              apiBase,
              onLive: setLiveLibrary,
              token: appAccessToken,
            })
          ),
          (stop) => Effect.sync(stop)
        )
      ),
      Effect.ignore,
      Effect.forkScoped
    );
  }, [store]);
  return null;
}
