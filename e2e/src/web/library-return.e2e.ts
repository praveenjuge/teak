import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { gotoApp } from "../helpers/app";
import { seedScenario } from "../helpers/seed";
import { pageIdle } from "../helpers/test";
import { expect, generateTestContent, test } from "./fixtures";

/** How late a read of the card itself comes. */
const LATE_MS = 500;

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
      let held = 0;
      yield* Effect.promise(() =>
        browser.route(`**/v1/cards/${id}?**`, (route) =>
          runSpec(
            Effect.gen(function* () {
              held += 1;
              yield* Effect.sleep(LATE_MS);
              yield* Effect.promise(() => route.continue());
              held -= 1;
            })
          )
        )
      );
      const everything = screen.getByRole("link", "Everything");
      yield* gotoApp(browser, "/");
      yield* Effect.promise(() => expect(card).toBeVisible());

      for (const { away, back, page, put } of [
        {
          away: "Archive",
          back: "Unarchive",
          page: "Archive",
          put: (other: string) => library.client.cards.setArchived(other, true),
        },
        {
          away: "Move to Trash",
          back: "Restore",
          page: "Trash",
          put: (other: string) => library.client.cards.delete(other),
        },
      ]) {
        yield* Effect.promise(() => card.secondaryTap());
        yield* Effect.promise(() =>
          screen.getByRole("menuitem", away, { exact: false }).click()
        );
        yield* Effect.promise(() => expect(card).toBeHidden());
        yield* Effect.promise(() => screen.getByRole("link", page).click());
        yield* Effect.promise(() =>
          expect(card, `the moved card in ${page}`).toBeVisible()
        );
        yield* Effect.promise(() => card.secondaryTap());
        yield* Effect.promise(() =>
          screen.getByRole("menuitem", back, { exact: false }).click()
        );
        yield* Effect.promise(() => expect(card).toBeHidden());
        // The live echo of the change, held back above, comes in between: it is
        // over once a later change shows here and no read is held.
        const later = yield* library.create(`Later in ${page}`);
        yield* Effect.promise(() => put(later));
        yield* Effect.promise(() =>
          expect(
            browser.locator(`main [data-card-id="${later}"]`),
            `the later card in ${page}`
          ).toBeVisible()
        );
        yield* Effect.promise(() => expect.poll(() => held).toBe(0));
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
      yield* pageIdle(browser);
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
