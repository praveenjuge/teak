import { type Browser, test as bareTest } from "@e2e-dev/web";
import { expect as e2eExpect, type Locator, type Screen } from "e2e";
import { Duration, Effect } from "effect";
import { eventually, NotYet, until } from "../effect/waits";
import { testedOrigin } from "./env";
import { slowAnswers, watchPages } from "./page-watch";

export type { Browser } from "@e2e-dev/web";
export { describe } from "@e2e-dev/web";
export { expect, type Locator, type Screen } from "e2e";

export interface Surface {
  browser: Browser;
  screen: Screen;
}

/** Every page a test opens is watched for what none may do (page-watch.ts). */
const watched = (
  { browser }: Surface,
  use: (browser: Browser) => Promise<void>
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const origin = testedOrigin();
      if (origin === null) {
        return yield* Effect.promise(() => use(browser));
      }
      yield* slowAnswers(browser);
      const watch = yield* watchPages(browser, origin);
      yield* Effect.promise(() => use(browser));
      const unexpected = yield* watch.unexpected;
      if (unexpected.length > 0) {
        throw new Error(
          `Teak's pages did what none may (page-watch.ts):\n${unexpected
            .map(({ detail, kind }) => `${kind}: ${detail}`)
            .join("\n")}`
        );
      }
    })
  );

// e2e lets a fixture take over a built-in one, but its types don't.
export const test = bareTest.extend({ browser: watched } as never);

/**
 * Re-runs a block of steps and assertions until it passes or the deadline ends,
 * then throws with its last error; the counterpart of Playwright's
 * `expect(fn).toPass()`. Use it only where the whole block must be retried
 * together; a single assertion already waits on its own.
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
