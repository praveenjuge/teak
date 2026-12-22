import { Clock, Effect, FiberSet, Option } from "effect";
import { listen } from "@/lib/scoped";
import { storeOver } from "@/lib/storage";

const RELOADED_AT_KEY = "teak:stale-chunk-reload";
// A second failure this soon after a reload is a real outage, not a deploy,
// so the page stays and shows its error instead of reloading in a loop.
const RELOAD_COOLDOWN_MS = 10_000;
// Leaving a page cancels the files it was still loading, and Safari reports
// each one as a failed chunk. Reloading then would cut off the page the
// person is going to, so failures this soon after `beforeunload` are left
// alone. The window ends on its own, as a leave the person cancels (the
// unsaved-draft prompt) has no event of its own.
const LEAVING_MS = 5000;
// On Back and Forward, Safari reports those files a few milliseconds before
// `beforeunload`, so a reload waits this long to hear that the page is going.
const MAY_BE_LEAVING_MS = 100;

let pageReloading = false;

/**
 * Whether this page is reloading for a deploy's files. Its error screens
 * stay blank and unreported meanwhile: Vite hands a held-back import
 * `undefined`, which fails the page it was for as the page goes.
 */
export const reloadingForStaleChunk = (): boolean => pageReloading;

/**
 * A tab opened before a deploy asks for code-split files the new deploy no
 * longer has. Vite reports that as `vite:preloadError`; reloading once loads
 * the new deploy's files. It watches for that until the Scope closes.
 */
export const reloadOnStaleChunk = Effect.fnUntraced(function* (
  target: Window = window
) {
  const clock = yield* Clock.Clock;
  const now = () => clock.currentTimeMillisUnsafe();
  const run = yield* FiberSet.makeRuntime<never>();
  let leftAt: number | null = null;
  let reloading = false;
  let reloadStarted = false;
  const isLeaving = () => leftAt !== null && now() - leftAt < LEAVING_MS;
  const session = Effect.sync(() =>
    storeOver(Option.liftThrowable(() => target.sessionStorage)())
  );
  const keepTime = (time: number) =>
    Effect.flatMap(session, (store) =>
      store.set(RELOADED_AT_KEY, String(time))
    );
  const reload = Effect.gen(function* () {
    yield* Effect.sleep(MAY_BE_LEAVING_MS);
    while (isLeaving()) {
      // Still here after this, the leave was cancelled and the page lacks
      // its files.
      yield* Effect.sleep(LEAVING_MS);
    }
    yield* keepTime(now());
    reloadStarted = true;
    target.location.reload();
  }).pipe(Effect.ignore);
  // The reload is only safe when its time can be kept: without it, a chunk
  // that is really gone would reload the tab forever. Blocked storage leaves
  // Vite's error to the page's error screen instead.
  const mayReload = Effect.gen(function* () {
    const last = Number(yield* (yield* session).get(RELOADED_AT_KEY));
    if (last && now() - last < RELOAD_COOLDOWN_MS) {
      return false;
    }
    yield* keepTime(now());
    return true;
  }).pipe(Effect.orElseSucceed(() => false));

  yield* listen(target, "beforeunload", () => {
    leftAt = now();
    // The person left before the reload began, so it wasn't a deploy, and
    // the next page may still reload for one.
    if (reloading && !reloadStarted) {
      run(Effect.ignore(keepTime(0)));
    }
  });
  yield* listen(target, "vite:preloadError", (event) => {
    // A deploy takes all of a page's files at once (a route's component and
    // its error screen are two), so the rest fail right after the first.
    // The reload under way covers them; letting one through would show and
    // report the error screen as the page goes.
    if (reloading) {
      event.preventDefault();
      return;
    }
    if (isLeaving()) {
      return;
    }
    // Offline, a file fails because the network is gone, not the deploy,
    // and a reload would swap the working app for the browser's "No
    // internet" page. The import fails instead, and its loader retries when
    // the connection is back (`onlineRetry`).
    if (target.navigator.onLine === false) {
      return;
    }
    // Vite looks at the event as soon as this returns, so it can't wait.
    if (!Effect.runSync(mayReload)) {
      return;
    }
    event.preventDefault();
    reloading = true;
    pageReloading = true;
    run(reload);
  });
});
