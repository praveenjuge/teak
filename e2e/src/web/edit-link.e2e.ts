import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { gotoApp } from "../helpers/app";
import { expect, test } from "./fixtures";

test("editing a link validates its address and leaves the card open", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const url = `https://example.com/edit-${Date.now()}`;
      const cardId = yield* library.create(url, { cardType: "link", url });
      yield* gotoApp(browser, `/?card=${cardId}`);
      const edit = screen.getByRole("button", /^Edit link/);
      yield* Effect.promise(() => edit.click());
      const editor = screen.getByRole("dialog", "Edit link");
      const address = editor.getByLabel("Address");
      yield* Effect.promise(() => expect(address).toBeFocused());
      yield* Effect.promise(() => expect(address).toHaveValue(url));
      yield* Effect.promise(() => address.fill("ftp://example.com"));
      yield* Effect.promise(() => address.press("Enter"));
      yield* Effect.promise(() =>
        expect(editor.getByRole("alert")).toHaveText(
          "Use an http or https link."
        )
      );
      yield* Effect.promise(() => browser.keyboard.press("Escape"));
      yield* Effect.promise(() => expect(editor).toBeHidden());
      yield* Effect.promise(() => expect(edit).toBeFocused());
      yield* Effect.promise(() => edit.click());
      yield* Effect.promise(() => expect(address).toHaveValue(url));
      const next = `${url}-changed`;
      yield* Effect.promise(() => address.fill(next));
      yield* Effect.promise(() => editor.getByRole("button", "Save").click());
      yield* Effect.promise(() => expect(editor).toBeHidden());
      yield* Effect.promise(() => expect(edit).toBeVisible());
      yield* Effect.promise(() =>
        expect
          .poll(() =>
            runSpec(
              Effect.promise(() => library.client.cards.get(cardId)).pipe(
                Effect.map((value) => value.url)
              )
            )
          )
          .toBe(next)
      );
    })
  ));

test("typing a link title and pressing Enter saves it and keeps the card open", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const url = `https://example.com/title-${Date.now()}`;
      const id = yield* library.create(url, { cardType: "link", url });
      const newer = yield* library.create("Title neighbour");
      yield* gotoApp(browser, `/?card=${id}`);
      const dialog = screen.getByRole("dialog");
      const title = dialog.getByRole("textbox", "Title");
      yield* Effect.promise(() => title.fill(""));
      yield* Effect.promise(() => browser.keyboard.type("Reading list"));
      yield* Effect.promise(() => expect(title).toHaveValue("Reading list"));
      yield* Effect.promise(() => title.press("Enter"));
      yield* Effect.promise(() => expect(title).not.toBeFocused());
      yield* Effect.promise(() => expect(dialog).toBeVisible());
      yield* Effect.promise(() =>
        expect
          .poll(() =>
            runSpec(
              Effect.promise(() => library.client.cards.get(id)).pipe(
                Effect.map((value) => value.metadataTitle)
              )
            )
          )
          .toBe("Reading list")
      );
      // The dialog still hears its keys.
      yield* Effect.promise(() =>
        expect(dialog.getByRole("button", "Previous card")).toBeEnabled()
      );
      yield* Effect.promise(() => browser.keyboard.press("ArrowLeft"));
      yield* Effect.promise(() =>
        expect
          .poll(() =>
            runSpec(
              Effect.promise(() => browser.url()).pipe(
                Effect.map((value) => new URL(value).searchParams.get("card"))
              )
            )
          )
          .toBe(newer)
      );
    })
  ));

test("Escape closes the card actions menu and restores focus to its trigger", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const id = yield* library.create("Card menu focus");
      yield* gotoApp(browser, `/?card=${id}`);
      const dialog = screen.getByRole("dialog");
      const more = dialog.getByRole("button", "More actions");
      yield* Effect.promise(() => more.focus());
      yield* Effect.promise(() => more.press("Enter"));
      const menu = screen.getByRole("menu");
      yield* Effect.promise(() => expect(menu).toBeVisible());
      yield* Effect.promise(() => browser.keyboard.press("ArrowDown"));
      yield* Effect.promise(() => browser.keyboard.press("Escape"));
      yield* Effect.promise(() => expect(menu).toBeHidden());
      yield* Effect.promise(() => expect(more).toBeFocused());
      yield* Effect.promise(() => expect(dialog).toBeVisible());
    })
  ));
