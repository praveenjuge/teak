import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { gotoApp } from "../helpers/app";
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

test("a color saved with alpha is removed by its RGB, and Undo restores it", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const cardId = yield* savePalette(library, ["#FF000080", "#00FF00"]);
      yield* gotoApp(browser, `/?card=${cardId}`);
      const dialog = screen.getByRole("dialog", "Palette");
      yield* Effect.promise(() =>
        dialog.getByRole("button", "Remove #FF000080").click()
      );
      yield* Effect.promise(() =>
        expect(dialog.getByRole("button", "Copy #FF000080")).toBeHidden()
      );
      yield* Effect.promise(() =>
        expect(screen.getByText("Removed #FF0000")).toBeVisible()
      );
      yield* Effect.promise(() =>
        expect
          .poll(() =>
            runSpec(
              Effect.promise(() => library.client.cards.get(cardId)).pipe(
                Effect.map((value) => value.colors.map((color) => color.hex))
              )
            )
          )
          .toEqual(["#00FF00"])
      );

      yield* Effect.promise(() => screen.getByRole("button", "Undo").click());
      yield* Effect.promise(() =>
        expect(dialog.getByRole("button", "Copy #FF000080")).toBeVisible()
      );
      yield* Effect.promise(() =>
        expect
          .poll(() =>
            runSpec(
              Effect.promise(() => library.client.cards.get(cardId)).pipe(
                Effect.map((value) => value.colors.map((color) => color.hex))
              )
            )
          )
          .toEqual(["#00FF00", "#FF000080"])
      );
    })
  ));

test("a full palette has no Add color, and a one-color palette nothing to remove", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const twelve = Array.from(
        { length: 12 },
        (_, index) =>
          `#0000${index.toString(16).padStart(2, "0").toUpperCase()}`
      );
      const fullId = yield* savePalette(library, twelve);
      yield* gotoApp(browser, `/?card=${fullId}`);
      const dialog = screen.getByRole("dialog", "Palette");
      yield* Effect.promise(() =>
        expect(dialog.getByRole("button", "Copy #00000B")).toBeVisible()
      );
      yield* Effect.promise(() =>
        expect(dialog.getByRole("button", "Add color")).toBeHidden()
      );
      yield* Effect.promise(() =>
        expect(dialog.getByRole("button", "Remove #00000B")).toBeVisible()
      );

      const singleId = yield* savePalette(library, ["#E63946"]);
      yield* gotoApp(browser, `/?card=${singleId}`);
      yield* Effect.promise(() =>
        expect(dialog.getByRole("button", "Copy #E63946")).toBeVisible()
      );
      yield* Effect.promise(() =>
        expect(dialog.getByRole("button", "Add color")).toBeVisible()
      );
      yield* Effect.promise(() =>
        expect(dialog.getByRole("button", "Remove #E63946")).toBeHidden()
      );
    })
  ));

test("Escape dismisses Add color and the swatch menu removes only its target", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const id = yield* savePalette(library, ["#123456", "#ABCDEF", "#998877"]);
      yield* gotoApp(browser, `/?card=${id}`);
      const dialog = screen.getByRole("dialog", "Palette");
      const add = dialog.getByRole("button", "Add color");
      yield* Effect.promise(() => add.click());
      const hex = screen.getByRole("textbox", "Hex code");
      yield* Effect.promise(() => hex.fill("654321"));
      yield* Effect.promise(() => hex.press("Escape"));
      yield* Effect.promise(() => expect(hex).toBeHidden());
      yield* Effect.promise(() => expect(dialog).toBeVisible());
      yield* Effect.promise(() =>
        dialog.getByRole("button", "Copy #ABCDEF").secondaryTap()
      );
      yield* Effect.promise(() =>
        screen.getByRole("menuitem", "Remove color").click()
      );
      yield* Effect.promise(() =>
        expect
          .poll(() =>
            runSpec(
              Effect.promise(() => library.client.cards.get(id)).pipe(
                Effect.map((value) => value.colors.map((color) => color.hex))
              )
            )
          )
          .toEqual(["#123456", "#998877"])
      );
    })
  ));
