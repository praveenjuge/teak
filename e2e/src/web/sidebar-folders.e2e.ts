import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { appPathname, gotoApp } from "../helpers/app";
import { expect, test } from "./fixtures";

test("the sidebar's folders: a modified click, their color, and leaving a new name or a deleted folder", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const make = (name: string) =>
        Effect.promise(() =>
          library.client.folders.create({ color: "blue", name })
        );
      const travel = yield* make("Travel");
      yield* make("Recipes");
      yield* gotoApp(browser, "/");
      const path = () => browser.url().then(appPathname);
      const link = screen.getByRole("link", "Travel");
      // The browser opens the new tab itself, if the app leaves it the click.
      yield* Effect.promise(() =>
        browser.evaluate(() => {
          const page = window as unknown as { __taken: boolean | null };
          page.__taken = null;
          window.addEventListener("click", (event) => {
            page.__taken ??= event.defaultPrevented;
          });
          return null;
        })
      );
      yield* Effect.promise(() => link.click({ modifiers: ["ControlOrMeta"] }));
      const taken = () =>
        browser.evaluate(
          () => (window as unknown as { __taken: boolean | null }).__taken
        );
      yield* Effect.promise(() => expect.poll(taken).toBe(false));
      expect(yield* Effect.promise(path)).toBe("/");

      const menu = Effect.promise(() =>
        screen.getByRole("button", "More for Travel").click()
      );
      yield* menu;
      yield* Effect.promise(() =>
        expect(browser.locator('[aria-label="More for Recipes"]')).toBeVisible()
      );
      yield* Effect.promise(() =>
        screen.getByRole("menuitem", "Color").click()
      );
      yield* Effect.promise(() =>
        expect(screen.getByRole("menuitemradio", "Blue")).toHaveAttribute(
          "aria-checked",
          "true"
        )
      );
      yield* Effect.promise(() =>
        screen.getByRole("menuitemradio", "No color").click()
      );
      yield* Effect.promise(() =>
        expect
          .poll(() =>
            library.client.folders.get(travel.id).then(({ color }) => color)
          )
          .toBeNull()
      );
      // The menu stays, to try another color.
      yield* Effect.promise(() => browser.keyboard.press("Escape"));
      yield* Effect.promise(() => browser.keyboard.press("Escape"));
      yield* Effect.promise(() =>
        expect(screen.getByRole("menu")).toHaveCount(0)
      );

      // Leaving the new folder's name goes back to its button.
      const add = screen.getByRole("button", "New folder").first();
      const name = screen.getByLabel("New folder name");
      yield* Effect.promise(() => add.click());
      yield* Effect.promise(() => expect(name).toBeFocused());
      yield* Effect.promise(() => browser.keyboard.press("Escape"));
      yield* Effect.promise(() => expect(name).toHaveCount(0));
      yield* Effect.promise(() => expect(add).toBeFocused());

      yield* Effect.promise(() => link.click());
      yield* Effect.promise(() => expect.poll(path).toBe(`/f/${travel.id}`));
      yield* menu;
      yield* Effect.promise(() =>
        screen.getByRole("menuitem", "Delete").click()
      );
      yield* Effect.promise(() => expect.poll(path).toBe("/"));
      yield* Effect.promise(() => expect(link).toHaveCount(0));
    })
  ));
