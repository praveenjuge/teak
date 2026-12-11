import { useAuth } from "@workos/authkit-tanstack-react-start/client";
import { Effect } from "effect";
import { appAccessToken } from "@/lib/appApi";
import { useAppStore } from "@/lib/appStore";
import { setOfflineJournal } from "@/lib/offlineSync";
import { appApiBase } from "@/lib/public-env";
import { useScoped } from "@/lib/scoped";
import { Flag, storedKey, Text } from "@/lib/storage";

/**
 * Opens the signed-in person's journal of offline saves and edits
 * (`lib/offlineJournal.ts`) and syncs it to their vault. Its code loads on
 * its own after the page.
 */
export function OfflineSync() {
  const store = useAppStore();
  const userId = useAuth().user?.id ?? null;
  useScoped(() => {
    const apiBase = appApiBase();
    if (
      !(apiBase && userId) ||
      typeof WebSocket === "undefined" ||
      typeof indexedDB === "undefined"
    ) {
      return Effect.void;
    }
    return Effect.tryPromise(() => import("@/lib/offlineJournal")).pipe(
      Effect.flatMap(({ startOfflineJournal }) =>
        Effect.acquireRelease(
          Effect.sync(() =>
            startOfflineJournal({
              apiBase,
              open: setOfflineJournal,
              onSynced: () => Effect.runFork(store.invalidateQueries()),
              identityKey: storedKey(
                "local",
                `teak.sync.identity.${userId}`,
                Text
              ),
              token: appAccessToken,
              unsentKey: storedKey("local", `teak.sync.unsent.${userId}`, Flag),
              userId,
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
