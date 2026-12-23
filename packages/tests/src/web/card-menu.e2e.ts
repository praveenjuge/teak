import { Effect } from "effect";
import { runSpec } from "../effect/suite";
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
      yield* Effect.promise(() => browser.goto("/"));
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

test("a full size card's buttons stay in reach as its details scroll, and its keys work after they go", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const id = yield* library.create(generateTestContent("Pinned buttons"), {
        notes: "A long line of notes.\n".repeat(60),
      });
      // Short enough that the details scroll past the buttons with the notes alone,
      // before the card has a summary or tags.
      yield* Effect.promise(() =>
        browser.setViewport({ height: 420, width: 1280 })
      );
      yield* gotoApp(browser, `/?card=${id}`);
      const dialog = screen.getByRole("dialog");
      // Beside the library the buttons are in a bar that never scrolls.
      yield* Effect.promise(() =>
        dialog.getByRole("button", "Open full size").click()
      );
      const pinned = browser.locator('[data-testid="pinned-card-actions"]');
      const scrollDetails = (top: number) =>
        Effect.promise(() =>
          browser.evaluate((to) => {
            document
              .querySelector('[role="dialog"] aside')
              ?.scrollTo({ behavior: "instant", top: to });
            return to;
          }, top)
        );
      yield* Effect.promise(() =>
        expect(dialog.getByRole("button", "Favorite")).toBeVisible()
      );
      yield* Effect.promise(() => expect(pinned).toBeHidden());

      yield* Effect.promise(() =>
        expect(dialog.getByRole("textbox", "Notes")).toHaveValue(
          /A long line of notes/u
        )
      );
      yield* scrollDetails(10_000);
      const favorite = pinned.getByRole("button", "Favorite");
      yield* Effect.promise(() => expect(favorite).toBeVisible());
      // `click` first scrolls to where a sticky button would be without sticking,
      // which at times is the top of the details.
      const at = yield* Effect.promise(() => favorite.boundingBox());
      yield* Effect.promise(() =>
        browser.mouse.move(
          (at?.x ?? 0) + (at?.width ?? 0) / 2,
          (at?.y ?? 0) + (at?.height ?? 0) / 2
        )
      );
      yield* Effect.promise(() => browser.mouse.down());
      yield* Effect.promise(() => browser.mouse.up());
      yield* Effect.promise(() =>
        expect(pinned.getByRole("button", "Unfavorite")).toBeFocused()
      );

      yield* scrollDetails(0);
      yield* Effect.promise(() => expect(pinned).toBeHidden());
      yield* Effect.promise(() => browser.keyboard.press("f"));
      yield* Effect.promise(() =>
        expect(dialog.getByRole("button", "Favorite")).toHaveAttribute(
          "aria-pressed",
          "false"
        )
      );
    })
  ));
