import { useAuth } from "@workos/authkit-tanstack-react-start/client";
import { Effect } from "effect";
import { appCall } from "@/lib/appApi";
import { refreshLiveQueries, writeState } from "@/lib/appQueryClient";
import { useAppStore } from "@/lib/appStore";
import { readsLocally } from "@/lib/localLibrary/reader";
import { useScoped } from "@/lib/scoped";

const LIBRARY_KEY = ["app", "listLibraryCards"];

/**
 * Keeps the signed-in person's cards in this browser (`lib/localLibrary/`),
 * so library lists, filters, sorts and a search's first matches come from
 * the browser. Its code loads on its own after the page; without
 * IndexedDB, or until the copy is ready, the app reads from the server.
 */
export function LocalLibrary() {
  const store = useAppStore();
  const userId = useAuth().user?.id ?? null;
  useScoped(() => {
    if (!userId || typeof indexedDB === "undefined") {
      return Effect.void;
    }
    return Effect.tryPromise(() => import("@/lib/localLibrary/library")).pipe(
      Effect.flatMap(({ startLocalLibrary }) =>
        Effect.acquireRelease(
          Effect.sync(() =>
            startLocalLibrary({
              call: appCall as never,
              refresh: () =>
                refreshLiveQueries(store, (query) =>
                  readsLocally(query.queryKey)
                ),
              userId,
              writeEpoch: () => writeState(LIBRARY_KEY).epoch,
            })
          ),
          (stop) => Effect.sync(stop)
        )
      ),
      Effect.ignore,
      Effect.forkScoped
    );
  }, [store, userId]);
  return null;
}
