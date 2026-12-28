import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { gotoApp } from "../helpers/app";
import type { Browser } from "../helpers/test";
import { expect, test } from "./fixtures";

interface MoveWindow {
  __moves: { finished: boolean; parts: string[] }[];
}

/** Notes what each view transition moves, and whether it ran to its end. */
const watchMoves = (browser: Browser) =>
  browser.evaluate(() => {
    const page = window as unknown as MoveWindow;
    page.__moves = [];
    const start = document.startViewTransition.bind(document);
    document.startViewTransition = (update) => {
      const transition = start(update);
      const move = { finished: false, parts: [] as string[] };
      page.__moves.push(move);
      const animations: Animation[] = [];
      transition.ready
        .then(() => {
          for (const animation of document.getAnimations()) {
            const part = (animation.effect as KeyframeEffect).pseudoElement;
            if (part?.endsWith("(open-card)")) {
              animations.push(animation);
              move.parts.push(part);
            }
          }
          // One that is cut short cancels these instead.
          return Promise.all(animations.map(({ finished }) => finished));
        })
        .then(() => {
          move.finished = animations.length > 0;
        })
        .catch(() => undefined);
      return transition;
    };
    return null;
  });

const moves = (browser: Browser) =>
  browser.evaluate(() =>
    (window as unknown as MoveWindow).__moves.map(({ finished, parts }) => ({
      finished,
      parts: [...new Set(parts)].sort(),
    }))
  );

test("a card grows out of its tile and goes back into it", ({
  browser,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const id = yield* library.create("A card that moves");
      yield* library.create("A card that stays");
      yield* gotoApp(browser, "/");
      const tile = browser.locator(`[data-card-id="${id}"]`);
      const panel = browser.locator("[data-card-frame] .card-view");
      const whole = {
        finished: true,
        parts: ["group", "new", "old"].map(
          (part) => `::view-transition-${part}(open-card)`
        ),
      };
      yield* Effect.promise(async () => {
        await expect(tile).toBeVisible();
        await watchMoves(browser);
        await tile.click();
        await expect(panel).toBeVisible();
        await expect.poll(() => moves(browser)).toEqual([whole]);
        await browser.keyboard.press("Escape");
        await expect(panel).toBeHidden();
        await expect.poll(() => moves(browser)).toEqual([whole, whole]);
        await expect(tile).toBeFocused();
      });
    })
  ));
