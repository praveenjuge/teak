import { Effect, Option, Result } from "effect";
import { readNow, removeNow, storedKey, Text, writeNow } from "@/lib/storage";
import { buildPostHogOptions } from "./posthog-config";

type PostHog = typeof import("./posthogSlim")["default"];
type PendingCall = (posthog: PostHog) => void;

const MAX_PENDING = 100;
const IDLE_TIMEOUT_MS = 3000;

let client: PostHog | undefined;
let enabled = false;
const pending: PendingCall[] = [];

const callSafely = (posthog: PostHog, call: PendingCall): boolean =>
  Result.isSuccess(Result.try(() => call(posthog)));

export const withPostHog = (call: PendingCall): void => {
  if (client) {
    callSafely(client, call);
    return;
  }
  if (enabled && pending.length < MAX_PENDING) {
    pending.push(call);
  }
};

const whenIdle = (callback: () => void) => {
  // Older Safari versions have no requestIdleCallback.
  if (typeof window.requestIdleCallback === "function") {
    window.requestIdleCallback(callback, { timeout: IDLE_TIMEOUT_MS });
    return;
  }
  setTimeout(callback, IDLE_TIMEOUT_MS);
};

// A page the site prerendered (Speculation Rules on teakvault.com) may never
// be shown: PostHog starts once the visitor actually opens it, and until
// then its calls wait in `pending` like any other early call.
const whenShown = (callback: () => void) => {
  if ((document as { prerendering?: boolean }).prerendering) {
    document.addEventListener("prerenderingchange", callback, { once: true });
    return;
  }
  callback();
};

const FIRST_GRID_PAGE_MARK = "teak:first-grid-page";
const GRID_WAIT_MS = 5000;

const whenLoaded = (callback: () => void) => {
  if (document.readyState === "complete") {
    callback();
    return;
  }
  window.addEventListener("load", () => callback(), { once: true });
};

/**
 * Calls back once the grid's first page has painted (`gridTiming.ts` marks
 * it), or after GRID_WAIT_MS on a page without one.
 */
const whenGridShown = (callback: () => void) => {
  let done = false;
  let observer: PerformanceObserver | undefined;
  const finish = () => {
    if (done) {
      return;
    }
    done = true;
    observer?.disconnect();
    clearTimeout(timeout);
    callback();
  };
  const timeout = setTimeout(finish, GRID_WAIT_MS);
  if (performance.getEntriesByName(FIRST_GRID_PAGE_MARK, "mark").length > 0) {
    finish();
    return;
  }
  if (typeof PerformanceObserver === "function") {
    observer = new PerformanceObserver((list) => {
      if (list.getEntriesByName(FIRST_GRID_PAGE_MARK).length > 0) {
        finish();
      }
    });
    observer.observe({ type: "mark" });
  }
};

/**
 * PostHog, its config call, the session recorder and the surveys script
 * (about 270 KB gz together) start only once the page has loaded and the
 * grid has painted, so none of it competes with the grid's images. Early
 * calls wait in `pending`, and web vitals are read from the browser's
 * buffered entries, so nothing is lost by starting late.
 */
const whenPageSettled = (callback: () => void) =>
  whenLoaded(() => whenGridShown(callback));

export const startPostHog = (
  token: string | undefined,
  superProperties: Record<string, string> = {}
): void => {
  if (!token || enabled) {
    return;
  }
  enabled = true;

  const onError = (event: ErrorEvent) => {
    const error = event.error ?? event.message;
    withPostHog((posthog) => posthog.captureException(error));
  };
  const onRejection = (event: PromiseRejectionEvent) => {
    const reason = event.reason;
    withPostHog((posthog) => posthog.captureException(reason));
  };
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);

  whenShown(() =>
    whenPageSettled(() =>
      whenIdle(() => {
        Effect.runFork(
          Effect.tryPromise(() => import("./posthogSlim")).pipe(
            Effect.flatMap(({ default: posthog, TEAK_POSTHOG_EXTENSIONS }) =>
              Effect.try(() => {
                posthog.init(token, {
                  ...buildPostHogOptions(),
                  __extensionClasses: TEAK_POSTHOG_EXTENSIONS,
                });
                posthog.register(superProperties);
                window.removeEventListener("error", onError);
                window.removeEventListener("unhandledrejection", onRejection);
                client = posthog;
                for (const call of pending.splice(0)) {
                  withPostHog(call);
                }
              })
            ),
            Effect.catch(() =>
              Effect.sync(() => {
                window.removeEventListener("error", onError);
                window.removeEventListener("unhandledrejection", onRejection);
                enabled = false;
                pending.length = 0;
              })
            )
          )
        );
      })
    )
  );
};

const sentIdentity = storedKey("local", "teak_posthog_identity", Text);

export const identifyPostHogUser = (
  userId: string,
  email: string | undefined
): void =>
  withPostHog((posthog) => {
    const identity = `${userId}|${email ?? ""}`;
    const sameUser = posthog.get_distinct_id() === userId;
    if (sameUser && Option.contains(readNow(sentIdentity), identity)) {
      return;
    }
    posthog.identify(userId, email ? { email } : undefined);
    if (!sameUser) {
      posthog.capture("signed_in");
    }
    writeNow(sentIdentity, identity);
  });

export const setPostHogPersonProperties = (
  properties: Record<string, string>
): void =>
  withPostHog((posthog) => {
    posthog.setPersonProperties(properties);
  });

export const resetPostHogUser = (): void =>
  withPostHog((posthog) => {
    posthog.reset();
    removeNow(sentIdentity);
  });
