import { Effect, Option, Result } from "effect";
import { readNow, removeNow, storedKey, Text, writeNow } from "@/lib/storage";
import { buildPostHogOptions } from "./posthog-config";

type PostHog = typeof import("posthog-js")["default"];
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
    whenIdle(() => {
      Effect.runFork(
        Effect.tryPromise(() => import("posthog-js")).pipe(
          Effect.flatMap(({ default: posthog }) =>
            Effect.try(() => {
              posthog.init(token, buildPostHogOptions());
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
