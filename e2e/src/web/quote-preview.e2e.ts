import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { gotoApp } from "../helpers/app";
import { expect, test } from "./fixtures";

test("an editable quote saves its text when closed", ({
  browser,
  library,
  screen,
}) =>
  runSpec(
    Effect.gen(function* () {
      const id = yield* library.create("Keep a field journal", {
        cardType: "quote",
      });
      yield* gotoApp(browser, `/?card=${id}`);
      const dialog = screen.getByRole("dialog", "Quote");
      const quote = dialog.getByRole("textbox", "Quote");
      yield* Effect.promise(() =>
        expect(quote).toHaveValue("Keep a field journal")
      );
      yield* Effect.promise(() =>
        quote.fill("Keep a field journal & sketchbook")
      );
      yield* Effect.promise(() => browser.keyboard.press("Escape"));
      yield* Effect.promise(() => expect(dialog).toBeHidden());
      yield* Effect.promise(() =>
        expect
          .poll(() => runSpec(library.read(id)))
          .toBe("Keep a field journal & sketchbook")
      );
    })
  ));
