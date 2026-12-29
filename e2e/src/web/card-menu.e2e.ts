import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { hold } from "../helpers/answers";
import { gotoApp } from "../helpers/app";
import { expect, generateTestContent, test } from "./fixtures";

test("a card's menu opens from More and Shift+F10, runs its letter shortcuts, and gives the focus back", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const text = generateTestContent("Card menu");
      const id = yield* library.create(text);
      yield* gotoApp(browser, "/");
      const card = browser.locator(`[data-card-id="${id}"]`);
      const shell = browser.locator(
        `[data-card-shell]:has([data-card-id="${id}"])`
      );
      const more = shell.getByRole("button", "More actions");
      const menu = screen.getByRole("menu", "More actions");
      yield* Effect.promise(() => expect(card).toBeVisible());

      yield* Effect.promise(() => card.hover());
      yield* Effect.promise(() => more.click());
      yield* Effect.promise(() => expect(menu).toBeVisible());
      yield* Effect.promise(() =>
        expect(more).toHaveAttribute("aria-expanded", "true")
      );
      yield* Effect.promise(() => more.click());
      yield* Effect.promise(() => expect(menu).toBeHidden());

      yield* Effect.promise(() => more.click());
      yield* Effect.promise(() => expect(menu).toBeVisible());
      yield* Effect.promise(() => browser.keyboard.press("f"));
      yield* Effect.promise(() => expect(menu).toBeHidden());
      yield* Effect.promise(() =>
        expect(shell.getByRole("button", "Unfavorite")).toHaveAttribute(
          "aria-pressed",
          "true"
        )
      );

      yield* Effect.promise(() => card.focus());
      yield* Effect.promise(() => browser.keyboard.press("Shift+F10"));
      yield* Effect.promise(() => expect(menu).toBeVisible());
      yield* Effect.promise(() => browser.keyboard.press("Escape"));
      yield* Effect.promise(() => expect(card).toBeFocused());
      yield* Effect.promise(() =>
        expect(screen.getByRole("dialog")).toBeHidden()
      );

      const favorite = shell.getByRole("button", "Unfavorite");
      yield* Effect.promise(() => favorite.hover());
      yield* Effect.promise(() =>
        expect(
          browser.locator('[data-slot="tooltip-content"][data-open]')
        ).toContainText("F")
      );
      yield* Effect.promise(() => favorite.click());
      yield* Effect.promise(() =>
        expect(shell.getByRole("button", "Favorite")).toHaveAttribute(
          "aria-pressed",
          "false"
        )
      );
    })
  ));

test("an open card's More menu sits under its button the first time it opens", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const id = yield* library.create("#E63946 #F1FAEE", {
        cardType: "palette",
      });
      yield* gotoApp(browser, `/?card=${id}`);
      const more = screen
        .getByRole("dialog", "Palette")
        .getByRole("button", "More actions");
      yield* Effect.promise(() => expect(more).toBeVisible());

      // The button's tooltip redraws it, which once cost the menu its button and
      // left it in the corner of the window.
      yield* Effect.promise(() => more.click());
      yield* Effect.promise(() =>
        expect(screen.getByRole("menuitem", "Move to Trash")).toBeVisible()
      );
      yield* Effect.promise(() =>
        expect(more).toHaveAttribute("aria-expanded", "true")
      );
      const gap = yield* Effect.promise(() =>
        browser.evaluate(() => {
          const box = (selector: string) =>
            document.querySelector(selector)?.getBoundingClientRect();
          const button = box(
            '[role="dialog"] [data-slot="dropdown-menu-trigger"]'
          );
          const menu = box('[role="menu"][data-open]');
          return button && menu
            ? {
                below: Math.round(menu.top - button.bottom),
                right: Math.round(menu.right - button.right),
              }
            : null;
        })
      );
      expect(gap).toEqual({ below: 4, right: 0 });
    })
  ));

test("a card moved to Trash closes, also before the server has sent all of it", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const text = generateTestContent("Trashed early");
      const id = yield* library.create(text);
      yield* gotoApp(browser, "/");
      const details = yield* hold(browser, "GET", `/v1/cards/${id}?*`);
      const card = browser.locator(`[data-card-id="${id}"]`);
      yield* Effect.promise(() => card.click());
      const dialog = screen.getByRole("dialog");
      yield* Effect.promise(() => expect(dialog).toContainText(text));
      yield* Effect.promise(() =>
        expect.poll(() => details.waiting.length).toBeGreaterThan(0)
      );

      yield* Effect.promise(() =>
        dialog.getByRole("button", "More actions").click()
      );
      yield* Effect.promise(() =>
        screen.getByRole("menuitem", "Move to Trash").click()
      );
      yield* Effect.promise(() => expect(dialog).toBeHidden());
      details.stop();
      yield* Effect.promise(() => expect(card).toHaveCount(0));
      yield* Effect.promise(() => expect(dialog).toBeHidden());
    })
  ));
