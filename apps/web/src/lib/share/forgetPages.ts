import { Effect } from "effect";
import { APP_PAGES_CACHE, FORGET_PAGES_MESSAGE } from "./appPages";

/** Counts the deletions, so `keepPageKept` knows a page needs keeping again. */
export const forgotten = { forGood: false, times: 0 };

/**
 * Deletes the library pages this browser kept (shareWorker.ts), for a change
 * they were drawn without, such as the language: the next visit then waits for
 * the server's page.
 */
export const forgetKeptPages: Effect.Effect<void> = Effect.suspend(() => {
  forgotten.times += 1;
  return "caches" in globalThis
    ? Effect.tryPromise(() => caches.delete(APP_PAGES_CACHE))
    : Effect.void;
}).pipe(Effect.ignore);

/** As `forgetKeptPages` when the person signs out: this page keeps no more. */
export const endKeptPages = Effect.suspend(() => {
  forgotten.forGood = true;
  // One the worker is still keeping must not land after the deletion.
  navigator.serviceWorker?.controller?.postMessage({
    type: FORGET_PAGES_MESSAGE,
  });
  return forgetKeptPages;
});
