// What the service worker (shareWorker.ts) and the pages that register it
// (ShareWorkerRegistration.tsx) agree on for the app's own files. Its own
// module, so a page imports these without the worker's source.

/** Cache Storage for the app's own fingerprinted files (`/app/assets`). */
export const APP_ASSETS_CACHE = "teak-app-assets-v1";
/** The most files it keeps; the oldest go first. A deploy adds ~40 to 150. */
export const APP_ASSETS_LIMIT = 500;
/** What a page posts to the worker: the asset URLs it loaded. */
export const APP_ASSETS_MESSAGE = "teak:app-assets";
