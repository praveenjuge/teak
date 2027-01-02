import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { hold, refuse } from "../helpers/answers";
import { gotoApp } from "../helpers/app";
import { expectProblem } from "../helpers/page-watch";
import type { EditorLibrary } from "./editor-library";
import { expect, test } from "./fixtures";

const savePalette = (library: EditorLibrary, hexes: string[]) =>
  library.create(hexes.join(" "), { cardType: "palette" });

test("a color is added from the hex field and removed with Undo", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const cardId = yield* savePalette(library, ["#E63946", "#F1FAEE"]);
      const savedHexes = () =>
        runSpec(
          Effect.promise(() => library.client.cards.get(cardId)).pipe(
            Effect.map((value) => value.colors.map((color) => color.hex))
          )
        );

      yield* gotoApp(browser, `/?card=${cardId}`);
      const dialog = screen.getByRole("dialog", "Palette");
      yield* Effect.promise(() =>
        dialog.getByRole("button", "Add color").click()
      );
      const hexField = screen.getByRole("textbox", "Hex code");
      yield* Effect.promise(() => hexField.fill("teal-ish"));
      yield* Effect.promise(() =>
        expect(
          screen.getByText("Enter a hex code, such as #FF5500")
        ).toBeVisible()
      );
      yield* Effect.promise(() =>
        expect(screen.getByRole("button", "Add")).toBeDisabled()
      );

      yield* Effect.promise(() => hexField.fill("e63946"));
      yield* Effect.promise(() =>
        expect(
          screen.getByText("#E63946 is already in this palette")
        ).toBeVisible()
      );

      yield* Effect.promise(() => hexField.fill("2a9d8f"));
      yield* Effect.promise(() => hexField.press("Enter"));
      yield* Effect.promise(() =>
        expect(dialog.getByRole("button", "Copy #2A9D8F")).toBeVisible()
      );
      yield* Effect.promise(() =>
        expect.poll(savedHexes).toEqual(["#E63946", "#F1FAEE", "#2A9D8F"])
      );

      yield* Effect.promise(() =>
        dialog.getByRole("button", "Remove #F1FAEE").click()
      );
      yield* Effect.promise(() =>
        expect(dialog.getByRole("button", "Copy #F1FAEE")).toBeHidden()
      );
      yield* Effect.promise(() =>
        expect.poll(savedHexes).toEqual(["#E63946", "#2A9D8F"])
      );
      yield* Effect.promise(() => screen.getByRole("button", "Undo").click());
      yield* Effect.promise(() =>
        expect(dialog.getByRole("button", "Copy #F1FAEE")).toBeVisible()
      );
      yield* Effect.promise(() =>
        expect.poll(savedHexes).toEqual(["#E63946", "#2A9D8F", "#F1FAEE"])
      );
    })
  ));

test("a refused color stays typed, Escape forgets one, and a swatch's menu removes only that swatch", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const cardId = yield* savePalette(library, ["#DEB887", "#00FF00"]);
      yield* gotoApp(browser, `/?card=${cardId}`);
      const dialog = screen.getByRole("dialog", "Palette");
      const add = dialog.getByRole("button", "Add color");
      const hexField = screen.getByRole("textbox", "Hex code");
      yield* Effect.promise(() => add.click());
      yield* Effect.promise(() => hexField.fill("ABC123"));
      yield* Effect.promise(() => hexField.press("Escape"));
      yield* Effect.promise(() => expect(hexField).toBeHidden());
      yield* Effect.promise(() => expect(dialog).toBeVisible());
      yield* Effect.promise(() => add.click());
      yield* Effect.promise(() => expect(hexField).toHaveValue(""));

      const outage = yield* refuse(
        browser,
        "PATCH",
        `/v1/cards/${cardId}`,
        400
      );
      const slow = yield* hold(browser, "PATCH", `/v1/cards/${cardId}`);
      yield* Effect.promise(() => hexField.fill("abc123"));
      yield* Effect.promise(() => hexField.press("Enter"));
      yield* Effect.promise(() => hexField.press("Enter"));
      yield* Effect.promise(() =>
        expect.poll(() => slow.waiting.length).toBe(1)
      );
      slow.send();
      yield* Effect.promise(() =>
        expect(browser.locator('[data-slot="toast"]')).toBeVisible()
      );
      yield* Effect.promise(() => expect(hexField).toHaveValue("abc123"));
      expect(slow.waiting).toHaveLength(0);
      expect(outage.sent).toHaveLength(1);
      yield* Effect.promise(() =>
        browser.unroute({ method: "PATCH", url: `**/v1/cards/${cardId}` })
      );
      yield* Effect.promise(() => hexField.press("Escape"));

      const green = dialog.getByRole("button", "Copy #00FF00");
      yield* Effect.promise(() => green.secondaryTap());
      yield* Effect.promise(() =>
        screen.getByRole("menuitem", "Remove color").click()
      );
      yield* Effect.promise(() => expect(green).toBeHidden());
      // The last one can't go, or there would be no palette.
      yield* Effect.promise(() =>
        expect(dialog.getByRole("button", "Copy #DEB887")).toBeVisible()
      );
      yield* Effect.promise(() =>
        expect(dialog.getByRole("button", "Remove #DEB887")).toHaveCount(0)
      );
    })
  ));

test("a palette of 12 can't grow, and one in Trash can only be copied from", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      // Cards in Trash are faded on purpose, and the pointer rests on one.
      expectProblem(browser, "unusable", /tile-swatch-code/);
      const twelve = Array.from(
        { length: 12 },
        (_, index) => `#0000${index.toString(16).padStart(2, "0")}`
      );
      const cardId = yield* savePalette(library, twelve);
      yield* gotoApp(browser, `/?card=${cardId}`);
      const dialog = screen.getByRole("dialog", "Palette");
      const remove = dialog.getByRole("button", "Remove #00000B");
      yield* Effect.promise(() => expect(remove).toBeVisible());
      yield* Effect.promise(() =>
        expect(dialog.getByRole("button", "Add color")).toHaveCount(0)
      );
      yield* Effect.promise(() => remove.click());
      yield* Effect.promise(() =>
        expect(dialog.getByRole("button", "Add color")).toBeVisible()
      );

      yield* Effect.promise(() => library.client.cards.delete(cardId));
      yield* gotoApp(browser, "/trash");
      yield* Effect.promise(() =>
        screen.getByRole("button", "Palette", { exact: false }).first().click()
      );
      yield* Effect.promise(() =>
        expect(dialog.getByRole("button", "Copy #000000")).toBeVisible()
      );
      yield* Effect.promise(() =>
        expect(dialog.getByRole("button", "Remove #000000")).toHaveCount(0)
      );
      yield* Effect.promise(() =>
        expect(dialog.getByRole("button", "Add color")).toHaveCount(0)
      );
    })
  ));
