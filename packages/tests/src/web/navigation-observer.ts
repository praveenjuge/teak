import { Effect } from "effect";
import type { Browser } from "../helpers/test";

type ObservedWindow = Window & {
  stopNavigationObservation?: () => NavigationObservation;
};

export interface NavigationObservation {
  elapsedMs: number;
  loading: string[];
}

export function observeNavigation(
  browser: Browser,
  navigate: () => Promise<unknown>,
  waitUntilReady: () => Promise<unknown>
): Promise<NavigationObservation> {
  const start = Effect.promise(() =>
    browser.evaluate(() => {
      const loading = new Set<string>();
      const startedAt = performance.now();
      let frame = 0;
      const sample = () => {
        for (const element of document.querySelectorAll(
          '[data-slot="page-loading"], [role="status"][aria-label="Loading cards"]'
        )) {
          if (element.checkVisibility({ visibilityProperty: true })) {
            loading.add(element.getAttribute("aria-label") ?? "Loading");
          }
        }
      };
      const tick = () => {
        sample();
        frame = requestAnimationFrame(tick);
      };
      const observer = new MutationObserver(sample);
      observer.observe(document.body, {
        attributes: true,
        childList: true,
        subtree: true,
      });
      frame = requestAnimationFrame(tick);
      (window as ObservedWindow).stopNavigationObservation = () => {
        sample();
        observer.disconnect();
        cancelAnimationFrame(frame);
        return {
          elapsedMs: performance.now() - startedAt,
          loading: [...loading],
        };
      };
      return null;
    })
  );
  const ready = Effect.gen(function* () {
    yield* Effect.promise(navigate);
    yield* Effect.promise(waitUntilReady);
    yield* Effect.promise(() =>
      browser.evaluate(
        (): Promise<null> =>
          // biome-ignore lint/plugin/no-promise-code: This animation-frame callback runs in the page, which has no Effect runtime.
          new Promise((resolve) => requestAnimationFrame(() => resolve(null)))
      )
    );
  });
  const stop = Effect.promise(() =>
    browser.evaluate(() => {
      const observedWindow = window as ObservedWindow;
      const result = observedWindow.stopNavigationObservation?.() ?? {
        elapsedMs: Number.POSITIVE_INFINITY,
        loading: ["Navigation observer stopped unexpectedly"],
      };
      observedWindow.stopNavigationObservation = undefined;
      return { elapsedMs: result.elapsedMs, loading: result.loading };
    })
  );
  return Effect.runPromise(
    start.pipe(
      Effect.andThen(
        ready.pipe(Effect.onError(() => Effect.ignoreCause(stop)))
      ),
      Effect.andThen(stop)
    )
  );
}
