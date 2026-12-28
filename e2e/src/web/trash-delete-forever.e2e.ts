import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { gotoApp } from "../helpers/app";
import { expect, test } from "./fixtures";

test("cards selected in Trash are deleted forever after a confirmation", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const marker = `forever${Date.now().toString(36)}`;
      const first = yield* library.create(`${marker} first`);
      const second = yield* library.create(`${marker} second`);
      yield* Effect.promise(() =>
        library.client.cards.bulk(
          "delete",
          [first, second].map((cardId) => ({ cardId }))
        )
      );

      yield* gotoApp(browser, `/trash?q=${marker}`);
      const main = screen.getByRole("main");
      yield* Effect.promise(() =>
        expect(
          main.getByText("Cards in Trash are deleted forever after 30 days.")
        ).toBeVisible({ timeout: 30_000 })
      );
      const firstCard = main.getByText(`${marker} first`, { exact: false });
      const secondCard = main.getByText(`${marker} second`, { exact: false });
      yield* Effect.promise(() => expect(firstCard).toBeVisible());
      yield* Effect.promise(() => expect(secondCard).toBeVisible());

      yield* Effect.promise(() => firstCard.click());
      const cardDialog = screen.getByRole("dialog");
      const remove = cardDialog.getByRole("button", "Delete forever");
      yield* Effect.promise(() => remove.click());
      const nested = screen.getByRole(
        "alertdialog",
        "Delete this card forever?"
      );
      yield* Effect.promise(() =>
        expect(nested.getByRole("button", "Cancel")).toBeFocused()
      );
      yield* Effect.promise(() => browser.keyboard.press("Escape"));
      yield* Effect.promise(() => expect(nested).toBeHidden());
      yield* Effect.promise(() => expect(remove).toBeFocused());
      yield* Effect.promise(() => browser.keyboard.press("Escape"));
      yield* Effect.promise(() => expect(cardDialog).toBeHidden());

      yield* Effect.promise(() => firstCard.secondaryTap());
      yield* Effect.promise(() =>
        screen.getByRole("menuitem", "Select", { exact: false }).click()
      );
      yield* Effect.promise(() => secondCard.click());
      yield* Effect.promise(() =>
        expect(screen.getByText("2 cards selected")).toBeVisible()
      );
      yield* Effect.promise(() =>
        expect(screen.getByRole("button", "Restore")).toBeVisible()
      );

      yield* Effect.promise(() =>
        screen.getByRole("button", "Delete forever").click()
      );
      const confirm = screen.getByRole(
        "alertdialog",
        "Delete 2 cards forever?"
      );
      yield* Effect.promise(() =>
        expect(
          confirm.getByText(
            "This permanently deletes 2 cards and their files. This can’t be undone."
          )
        ).toBeVisible()
      );
      yield* Effect.promise(() =>
        confirm.getByRole("button", "Cancel").click()
      );
      yield* Effect.promise(() => expect(confirm).toHaveCount(0));
      yield* Effect.promise(() =>
        expect(screen.getByText("2 cards selected")).toBeVisible()
      );

      yield* Effect.promise(() =>
        screen.getByRole("button", "Delete forever").click()
      );
      yield* Effect.promise(() =>
        screen
          .getByRole("alertdialog", "Delete 2 cards forever?")
          .getByRole("button", "Delete forever")
          .click()
      );
      yield* Effect.promise(() =>
        expect(screen.getByText("2 cards permanently deleted")).toBeVisible({
          timeout: 30_000,
        })
      );
      yield* Effect.promise(() => expect(firstCard).toHaveCount(0));
      yield* Effect.promise(() => expect(secondCard).toHaveCount(0));
      for (const id of [first, second]) {
        const missing = yield* Effect.tryPromise({
          try: () => library.client.cards.get(id),
          catch: (error) => error as { code?: string },
        }).pipe(
          Effect.match({ onFailure: ({ code }) => code, onSuccess: () => null })
        );
        expect(missing).toBe("NOT_FOUND");
      }
    })
  ));

test("Empty Trash sits to the right of how long Trash keeps cards", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      yield* library.create("Kept out of Trash");
      yield* gotoApp(browser, "/trash");
      const main = screen.getByRole("main");
      const note = main.getByText(
        "Cards in Trash are deleted forever after 30 days."
      );
      const button = main.getByRole("button", "Empty Trash");
      for (const viewport of [
        { width: 1440, height: 900 },
        { width: 390, height: 844 },
      ]) {
        yield* Effect.promise(() => browser.setViewport(viewport));
        yield* Effect.promise(() =>
          expect
            .poll(async () => {
              const [text, action] = await Promise.all([
                note.boundingBox(),
                button.boundingBox(),
              ]);
              return (
                text !== null &&
                action !== null &&
                action.x >= text.x + text.width &&
                action.y < text.y + text.height &&
                text.y < action.y + action.height
              );
            })
            .toBe(true)
        );
      }
    })
  ));
