import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { gotoApp } from "../helpers/app";
import { seedScenario } from "../helpers/seed";
import { expect, generateTestContent, test } from "./fixtures";

test("a card brought back from Archive or Trash shows in Everything", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const text = generateTestContent("Brought back");
      const id = yield* library.create(text);
      const card = browser.locator(`main [data-card-id="${id}"]`);
      yield* Effect.promise(() =>
        browser.route(`**/v1/cards/${id}?**`, (route) =>
          runSpec(
            Effect.gen(function* () {
              yield* Effect.sleep(1000);
              yield* Effect.promise(() => route.continue());
            })
          )
        )
      );
      const everything = screen.getByRole("link", "Everything");
      yield* gotoApp(browser, "/");
      yield* Effect.promise(() => expect(card).toBeVisible());

      for (const { away, back, page } of [
        { away: "Archive", back: "Unarchive", page: "Archive" },
        { away: "Move to Trash", back: "Restore", page: "Trash" },
      ]) {
        yield* Effect.promise(() => card.secondaryTap());
        yield* Effect.promise(() =>
          screen.getByRole("menuitem", away, { exact: false }).click()
        );
        yield* Effect.promise(() => expect(card).toBeHidden());
        yield* Effect.promise(() => screen.getByRole("link", page).click());
        yield* Effect.promise(() => expect(card).toBeVisible());
        yield* Effect.promise(() => card.secondaryTap());
        yield* Effect.promise(() =>
          screen.getByRole("menuitem", back, { exact: false }).click()
        );
        yield* Effect.promise(() => expect(card).toBeHidden());
        // The live echo of the change, held back above, comes in between.
        yield* Effect.sleep(2000);
        yield* Effect.promise(() => everything.click());
        yield* Effect.promise(() => expect(card).toBeVisible());
      }
    })
  ));

test("Back returns to the same place far down the library", ({
  browser,
  webAccount,
}) =>
  runSpec(
    Effect.gen(function* () {
      yield* seedScenario(webAccount, "ordering");
      yield* gotoApp(browser, "/");
      yield* Effect.promise(() =>
        expect(browser.locator("main [data-card-id]").first()).toBeVisible()
      );
      const scrollY = () => browser.evaluate(() => Math.round(window.scrollY));
      // The page grows as its end comes near.
      const down = () =>
        runSpec(
          Effect.gen(function* () {
            yield* Effect.promise(() =>
              browser.evaluate(() => {
                window.scrollTo(0, document.documentElement.scrollHeight);
                return null;
              })
            );
            return yield* Effect.promise(() => scrollY());
          })
        );
      yield* Effect.promise(() =>
        expect.poll(down, { timeout: 30_000 }).toBeGreaterThan(3000)
      );
      yield* Effect.promise(() =>
        browser.evaluate(() => {
          window.scrollBy(0, -400);
          return null;
        })
      );
      yield* Effect.sleep(500);
      const place = yield* Effect.promise(() => scrollY());
      const cards = () =>
        browser.evaluate(() =>
          [...document.querySelectorAll("main [data-card-id]")]
            .filter((element) => {
              const { bottom, top } = element.getBoundingClientRect();
              return top >= 0 && bottom <= window.innerHeight;
            })
            .map((element) => element.getAttribute("data-card-id"))
            .join()
        );
      const shown = yield* Effect.promise(() => cards());
      expect(shown).not.toBe("");

      yield* Effect.promise(() =>
        browser.evaluate(() => {
          document
            .querySelector<HTMLAnchorElement>('a[href$="/favorites"]')
            ?.click();
          return null;
        })
      );
      yield* Effect.promise(() =>
        expect.poll(() => browser.url()).toContain("/favorites")
      );
      yield* Effect.promise(() => expect.poll(scrollY).toBe(0));
      yield* Effect.promise(() => browser.back());
      yield* Effect.promise(() => expect.poll(cards).toBe(shown));
      expect(yield* Effect.promise(() => scrollY())).toBe(place);
    })
  ));
