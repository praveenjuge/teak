import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { gotoApp } from "../helpers/app";
import { expect, test } from "./fixtures";

const FONT_SWAP_SHIFT_ALLOWANCE = 0.01;

test("settings loads without shifting its layout", ({
  browser,
  screen,
  webAccount: email,
}) =>
  runSpec(
    Effect.gen(function* () {
      yield* Effect.promise(() =>
        browser.addInitScript(() => {
          const target = window as unknown as { __settingsShift: number };
          target.__settingsShift = 0;
          new PerformanceObserver((list) => {
            for (const entry of list.getEntries() as unknown as {
              hadRecentInput: boolean;
              value: number;
            }[]) {
              if (!entry.hadRecentInput) {
                target.__settingsShift += entry.value;
              }
            }
          }).observe({ buffered: true, type: "layout-shift" });
        })
      );

      yield* gotoApp(browser, "/settings");
      yield* Effect.promise(() =>
        expect(screen.getByRole("heading", "Settings")).toBeVisible()
      );
      yield* Effect.promise(() =>
        expect(screen.getByText(email)).toBeVisible()
      );
      yield* Effect.promise(() =>
        expect(screen.getByRole("progressbar", "Cards used")).toBeVisible()
      );

      const shift = yield* Effect.promise(() =>
        browser.evaluate(
          () =>
            new Promise<number>((resolve) => {
              requestAnimationFrame(() =>
                requestAnimationFrame(() =>
                  resolve(
                    (window as unknown as { __settingsShift: number })
                      .__settingsShift
                  )
                )
              );
            })
        )
      );
      expect(shift).toBeLessThan(FONT_SWAP_SHIFT_ALLOWANCE);
    })
  ));
