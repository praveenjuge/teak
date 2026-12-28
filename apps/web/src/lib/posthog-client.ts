import { Data, Effect, Fiber, Option, Result } from "effect";
import { readNow, removeNow, storedKey, Text, writeNow } from "@/lib/storage";
import { idle } from "./idle";
import { buildPostHogOptions, pageError } from "./posthog-config";
import { heard, listen } from "./scoped";

type PostHog = (typeof import("./posthogSlim"))["default"];
type PostHogCall = (posthog: PostHog) => void;

type Analytics = Data.TaggedEnum<{
  /** This build reports nowhere, or PostHog wouldn't start. */
  Off: Record<never, never>;
  /** Calls made before PostHog runs wait here. */
  Starting: { readonly calls: PostHogCall[] };
  Ready: { readonly posthog: PostHog };
}>;
const Analytics = Data.taggedEnum<Analytics>();

const MAX_WAITING = 100;
const IDLE_TIMEOUT_MS = 3000;

let analytics: Analytics = Analytics.Off();

/**
 * Hands PostHog to `call`: at once when it runs, so a sign-out can reset it
 * before the page goes, and when it starts otherwise. A call that throws is
 * dropped.
 */
export const withPostHog = (call: PostHogCall): void =>
  Analytics.$match(analytics, {
    Off: () => undefined,
    Ready: ({ posthog }) => {
      Result.try(() => call(posthog));
    },
    Starting: ({ calls }) => {
      if (calls.length < MAX_WAITING) {
        calls.push(call);
      }
    },
  });

// A page the site prerendered (Speculation Rules on teakvault.com) may never
// be shown: PostHog starts once the visitor actually opens it, and until
// then its calls wait like any other early call.
const pageShown = Effect.suspend(() =>
  (document as { prerendering?: boolean }).prerendering
    ? heard(document, "prerenderingchange")
    : Effect.void
);

const pageLoaded = Effect.suspend(() =>
  document.readyState === "complete" ? Effect.void : heard(window, "load")
);

const FIRST_GRID_PAGE_MARK = "teak:first-grid-page";
const GRID_WAIT_MS = 5000;

/**
 * Waits until the grid's first page has painted (`gridTiming.ts` marks it),
 * or GRID_WAIT_MS on a page without one.
 */
const gridShown = Effect.callback<void>((resume) => {
  if (performance.getEntriesByName(FIRST_GRID_PAGE_MARK, "mark").length > 0) {
    resume(Effect.void);
    return;
  }
  if (typeof PerformanceObserver !== "function") {
    return;
  }
  const observer = new PerformanceObserver((list) => {
    if (list.getEntriesByName(FIRST_GRID_PAGE_MARK).length > 0) {
      resume(Effect.void);
    }
  });
  observer.observe({ type: "mark" });
  return Effect.sync(() => observer.disconnect());
}).pipe(Effect.timeoutOption(GRID_WAIT_MS));

/** Reports the page's own errors until PostHog, which hears them, runs. */
const reportPageErrors = Effect.gen(function* () {
  yield* listen(window, "error", (event: ErrorEvent) => {
    const error = pageError(event);
    if (error !== null) {
      withPostHog((posthog) => posthog.captureException(error));
    }
  });
  yield* listen(
    window,
    "unhandledrejection",
    ({ reason }: PromiseRejectionEvent) => {
      withPostHog((posthog) => posthog.captureException(reason));
    }
  );
});

/** What shows that someone uses the page, or that a replay would help. */
const USE_EVENTS = [
  "pointerdown",
  "keydown",
  "wheel",
  "touchstart",
  "error",
  "unhandledrejection",
];

/**
 * Waits for the first use of the page. The window hears it before anything
 * on the page can stop it.
 */
const pageUsed = Effect.callback<void>((resume) => {
  const options = { capture: true, passive: true };
  const done = ({ target, type }: Event) => {
    // A picture that didn't load is an "error" too, but nobody did anything.
    if (type !== "error" || target === window) {
      resume(Effect.void);
    }
  };
  for (const type of USE_EVENTS) {
    window.addEventListener(type, done, options);
  }
  return Effect.sync(() => {
    for (const type of USE_EVENTS) {
      window.removeEventListener(type, done, options);
    }
  });
});

/**
 * Turns on session replay and surveys, whose scripts (about 135 KB gz) a
 * page nobody touches never downloads.
 */
const startReplayAndSurveys: PostHogCall = (posthog) => {
  posthog.startSessionRecording();
  // Surveys ignored PostHog's answer on whether the project has any while
  // they were off, so this asks for them outright.
  posthog.set_config({ advanced_enable_surveys: true, disable_surveys: false });
  posthog.surveys?.loadIfEnabled();
};

/**
 * PostHog and its config call start only once the page has loaded and the
 * grid has painted, so none of it competes with the grid's images. Early
 * calls wait, and web vitals are read from the browser's buffered entries,
 * so nothing is lost by starting late.
 */
export const startPostHog = Effect.fnUntraced(function* (
  token: string | undefined,
  superProperties: Record<string, string> = {}
) {
  if (!token || analytics._tag !== "Off") {
    return;
  }
  const calls: PostHogCall[] = [];
  analytics = Analytics.Starting({ calls });
  const used = yield* Effect.forkDetach(pageUsed, { startImmediately: true });
  yield* Effect.gen(function* () {
    yield* reportPageErrors;
    yield* pageShown;
    yield* pageLoaded;
    yield* gridShown;
    yield* idle(IDLE_TIMEOUT_MS);
    const { default: posthog, TEAK_POSTHOG_EXTENSIONS } =
      yield* Effect.tryPromise(() => import("./posthogSlim"));
    yield* Effect.try(() => {
      posthog.init(token, {
        ...buildPostHogOptions(),
        __extensionClasses: TEAK_POSTHOG_EXTENSIONS,
      });
      posthog.register(superProperties);
    });
    analytics = Analytics.Ready({ posthog });
    for (const call of calls) {
      withPostHog(call);
    }
  }).pipe(
    Effect.scoped,
    Effect.catch(() =>
      Effect.sync(() => {
        analytics = Analytics.Off();
      })
    )
  );
  yield* Fiber.join(used);
  yield* idle(IDLE_TIMEOUT_MS);
  withPostHog(startReplayAndSurveys);
});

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
