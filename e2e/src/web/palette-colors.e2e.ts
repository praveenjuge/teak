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
