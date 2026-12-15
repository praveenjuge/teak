import { Effect } from "effect";
import {
  APP_ORIGIN,
  appPathFor,
  hasUnsentOfflineSaves,
  LEGACY_APP_HOST,
} from "@/lib/legacyHost";
import { every, useScoped } from "@/lib/scoped";

const CHECK_EVERY_MS = 2000;

/**
 * On the old app.teakvault.com, moves the page to teakvault.com/app once
 * this browser has no offline saves left to sync for the old origin
 * (`lib/legacyHost.ts`). `OfflineSync` syncs them meanwhile, and clears the
 * flag this checks.
 */
export function LegacyHostHandoff() {
  useScoped(() => {
    if (window.location.hostname !== LEGACY_APP_HOST) {
      return Effect.void;
    }
    const moveWhenSynced = () => {
      if (hasUnsentOfflineSaves(window.localStorage)) {
        return;
      }
      const { pathname, search, hash } = window.location;
      window.location.replace(
        `${APP_ORIGIN}${appPathFor(pathname)}${search}${hash}`
      );
    };
    return Effect.sync(moveWhenSynced).pipe(
      Effect.andThen(every(CHECK_EVERY_MS, moveWhenSynced))
    );
  }, []);
  return null;
}
