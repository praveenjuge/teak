import type { Browser } from "@e2e-dev/web";
import { expect as e2eExpect, type Locator, type Screen } from "e2e";
import { Duration, Effect } from "effect";
import { eventually, NotYet, until } from "../effect/waits";

export type { Browser } from "@e2e-dev/web";
export { describe, test } from "@e2e-dev/web";
export { expect, type Locator, type Screen } from "e2e";

export interface Surface {
  browser: Browser;
  screen: Screen;
}

/**
 * Re-runs a block of steps and assertions until it passes or the deadline
 * ends, then throws with its last error; the counterpart of Playwright's
 * `expect(fn).toPass()`, run as the Effect harness's `eventually` (a
 * Schedule from 250 ms up to the longest of `intervals`). Use it only where
 * the whole block must be retried together; a single assertion already
 * waits on its own.
 */
export const retry = <E, R>(
  block: Effect.Effect<unknown, E, R>,
  options: { intervals?: number[]; timeout?: number } = {}
): Effect.Effect<void, never, R> =>
  eventually("retried block", Effect.asVoid(block), {
    maxInterval: Duration.millis(Math.max(...(options.intervals ?? [1000]))),
    timeout: Duration.millis(options.timeout ?? 15_000),
  });

/**
 * Answers once the page has drawn and gone idle, and has heard everything it
 * sent before that: for a check that something did not happen.
 */
export const pageIdle = (browser: Browser) =>
  Effect.promise(() =>
    browser.evaluate(
      () =>
        // eslint-disable-next-line teak/no-promise-code -- This runs in the page, which has no Effect runtime.
        new Promise<null>((resolve) => {
          requestAnimationFrame(() =>
            requestAnimationFrame(() =>
              requestIdleCallback(() => resolve(null), { timeout: 1000 })
            )
          );
        })
    )
  );

export const firstVisible = (
  locators: readonly Locator[],
  options: { timeout?: number } = {}
) =>
  until(
    "a visible locator",
    Effect.gen(function* () {
      for (const [index, locator] of locators.entries()) {
        if (
          yield* Effect.tryPromise(() => locator.isVisible()).pipe(
            Effect.catch(() => Effect.succeed(false))
          )
        ) {
          return index;
        }
      }
      return -1;
    }),
    (index) => index >= 0,
    {
      timeout: Duration.millis(options.timeout ?? 15_000),
      maxInterval: "250 millis",
    }
  );
const isRetryableActionError = (error: unknown) =>
  error instanceof Error &&
  /ACTION_FAILED|detached|not stable|LOCATOR_NOT_FOUND/.test(
    `${(error as { code?: string }).code ?? ""} ${error.message}`
  );

export const clickReplacedNode = (
  locator: Locator,
  options: { timeout?: number } = {}
) => {
  const timeout = options.timeout ?? 15_000;
  return Effect.gen(function* () {
    yield* Effect.promise(() => e2eExpect(locator).toBeVisible({ timeout }));
    yield* Effect.promise(() => e2eExpect(locator).toBeEnabled({ timeout }));
    yield* Effect.tryPromise({
      try: () => locator.click({ timeout: Math.min(timeout, 5000) }),
      catch: NotYet.fromThrown,
    });
  }).pipe(
    Effect.retry({
      times: 2,
      while: (error) => isRetryableActionError(error.cause),
    }),
    Effect.catch((error) => Effect.die(error.cause))
  );
};
