import { APP_BASE_PATH } from "@teak/shared/web/webRoutes";
import { Effect } from "effect";
import { heard } from "@/lib/scoped";
import { APP_ASSETS_MESSAGE } from "./appAssets";

/** The app's own files this page loaded, which the worker may not have yet. */
const loadedAssets = (): string[] =>
  performance
    .getEntriesByType("resource")
    .map((entry) => entry.name)
    .filter((url) =>
      new URL(url).pathname.startsWith(`${APP_BASE_PATH}/assets/`)
    );

const registerShareWorker = Effect.tryPromise(() =>
  navigator.serviceWorker.register(`${APP_BASE_PATH}/sw.js`, {
    scope: `${APP_BASE_PATH}/`,
  })
).pipe(
  Effect.andThen(() => Effect.tryPromise(() => navigator.serviceWorker.ready)),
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

/**
 * Registers `/app/sw.js`, which receives shares from the system share sheet
 * once the web app is installed and keeps the app's fingerprinted files on
 * disk (lib/share/shareWorker.ts). It runs on every page, so the worker is
 * in place before the first share, and hands it the files this page loaded
 * before the worker was there to see them.
 */
export const keepShareWorker = Effect.suspend(() => {
  if (!("serviceWorker" in navigator)) {
    return Effect.void;
  }
  const loaded =
    document.readyState === "complete" ? Effect.void : heard(window, "load");
  return Effect.forkScoped(Effect.andThen(loaded, registerShareWorker), {
    startImmediately: true,
  });
});
