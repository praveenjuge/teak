import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { gotoApp, reloadApp } from "../helpers/app";
import { expect, test } from "./fixtures";

const TAG = "shuffle-pass";
const COUNT = 12;

const seedOf = (url: Promise<string>) =>
  runSpec(
    Effect.promise(() => url).pipe(
      Effect.map((value) => new URL(value).searchParams.get("seed"))
    )
  );

test("shuffle keeps its order in the URL", ({ browser, screen, library }) =>
  runSpec(
    Effect.gen(function* () {
      yield* library.createMany(
        Array.from({ length: COUNT }, (_, index) => ({
          cardType: "text" as const,
          content: `Shuffle card ${String(index).padStart(2, "0")}`,
          tags: [TAG],
        }))
      );
      const card = (index: number) =>
        screen.getByRole(
          "button",
          `Text: Shuffle card ${String(index).padStart(2, "0")}`,
          { exact: false }
        );
      const order = () =>
        runSpec(
          Effect.gen(function* () {
            yield* Effect.promise(() =>
              expect
                .poll(() =>
                  browser.evaluate(
                    () => document.querySelectorAll("[data-card-id]").length
                  )
                )
                .toBe(COUNT)
            );
            return yield* Effect.promise(() =>
              browser.evaluate(() =>
                [...document.querySelectorAll("[data-card-id]")]
                  .map((element) => element.getAttribute("data-card-id"))
                  .join(",")
              )
            );
          })
        );
      const openSortMenu = () =>
        Effect.promise(() =>
          screen.getByRole("button", "View", { exact: false }).click()
        );

      yield* gotoApp(browser, `/?tag=${TAG}`);
      yield* Effect.promise(() =>
        expect(card(0)).toBeVisible({ timeout: 30_000 })
      );
      const newest = yield* Effect.promise(() => order());

      yield* openSortMenu();
      yield* Effect.promise(() =>
        screen.getByRole("menuitemradio", "Shuffle").click()
      );
      yield* Effect.promise(() =>
        expect.poll(() => seedOf(browser.url())).toMatch(/^\d+$/)
      );
      const firstSeed = yield* Effect.promise(() => seedOf(browser.url()));
      const reshuffle = screen.getByRole("button", "Reshuffle");
      yield* Effect.promise(() => expect(reshuffle).toBeVisible());
      yield* Effect.promise(() => expect.poll(order).not.toBe(newest));
      const firstOrder = yield* Effect.promise(() => order());

      yield* reloadApp(browser);
      yield* Effect.promise(() =>
        expect(card(0)).toBeVisible({ timeout: 30_000 })
      );
      expect(yield* Effect.promise(() => order())).toBe(firstOrder);

      yield* Effect.promise(() => reshuffle.click());
      yield* Effect.promise(() =>
        expect.poll(() => seedOf(browser.url())).not.toBe(firstSeed)
      );
      yield* Effect.promise(() => expect.poll(order).not.toBe(firstOrder));
      yield* Effect.promise(() => browser.back());
      yield* Effect.promise(() =>
        expect.poll(() => seedOf(browser.url())).toBe(firstSeed)
      );
      yield* Effect.promise(() => expect.poll(order).toBe(firstOrder));

      yield* openSortMenu();
      yield* Effect.promise(() =>
        screen.getByRole("menuitemradio", "Newest first").click()
      );
      yield* Effect.promise(() =>
        expect.poll(() => seedOf(browser.url())).toBeNull()
      );
      yield* Effect.promise(() => expect(reshuffle).toBeHidden());
      yield* Effect.promise(() => expect.poll(order).toBe(newest));
    })
  ));
