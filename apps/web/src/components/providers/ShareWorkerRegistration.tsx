import { APP_BASE_PATH } from "@teak/shared/webRoutes";
import { Effect } from "effect";
import { listen, useScoped } from "@/lib/scoped";
import { APP_ASSETS_MESSAGE } from "@/lib/share/appAssets";

/** The app's own files this page loaded, which the worker may not have yet. */
const loadedAssets = (): string[] =>
  performance
    .getEntriesByType("resource")
    .map((entry) => entry.name)
    .filter((url) =>
      new URL(url).pathname.startsWith(`${APP_BASE_PATH}/assets/`)
    );

/**
 * Registers `/app/sw.js`, which receives shares from the system share sheet
 * once the web app is installed and keeps the app's fingerprinted files on
 * disk (lib/share/shareWorker.ts). It runs on every page, so the worker is
 * in place before the first share, and hands it the files this page loaded
 * before the worker was there to see them.
 */
export function ShareWorkerRegistration() {
  useScoped(() => {
    if (!("serviceWorker" in navigator)) {
      return Effect.void;
    }
    const register = Effect.tryPromise(() =>
      navigator.serviceWorker.register(`${APP_BASE_PATH}/sw.js`, {
        scope: `${APP_BASE_PATH}/`,
      })
    ).pipe(
      Effect.andThen(() =>
        Effect.tryPromise(() => navigator.serviceWorker.ready)
      ),
      Effect.tap((registration) =>
        Effect.sync(() =>
          registration.active?.postMessage({
            type: APP_ASSETS_MESSAGE,
            urls: loadedAssets(),
          })
        )
      ),
      Effect.ignore
    );
    if (document.readyState === "complete") {
      return Effect.forkDetach(register);
    }
    return listen(window, "load", () => Effect.runFork(register), {
      once: true,
    });
  }, []);
  return null;
}
