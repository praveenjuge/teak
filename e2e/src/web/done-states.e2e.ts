import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { gotoApp } from "../helpers/app";
import { expect, test } from "./fixtures";

// The local stack can't fetch pages, so a new link has no category yet: it
// reads "Mark as done" and is never on the to-do list.
test("a link is marked done from its card, Undo clears it, and is:done finds it", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const url = `https://example.com/done-${Date.now()}`;
      const { cardId } = yield* Effect.promise(() =>
        library.client.cards.create({ content: url })
      );
      const completedAt = () =>
        runSpec(
          Effect.promise(() => library.client.cards.get(cardId)).pipe(
            Effect.map((value) => value.completedAt ?? null)
          )
        );

      yield* gotoApp(browser, `/?card=${cardId}`);
      const dialog = screen.getByRole("dialog");
      yield* Effect.promise(() =>
        dialog.getByRole("button", "Mark as done").click()
      );
      yield* Effect.promise(() =>
        expect(screen.getByText("Marked as done")).toBeVisible()
      );
      yield* Effect.promise(() =>
        expect(dialog.getByRole("button", "Marked as done")).toBeVisible()
      );

      yield* Effect.promise(() => browser.keyboard.press("Escape"));
      yield* Effect.promise(() => expect(dialog).toBeHidden());
      yield* Effect.promise(() => screen.getByRole("button", "Undo").click());
      yield* Effect.promise(() => expect.poll(completedAt).toBeNull());

      yield* gotoApp(browser, `/?card=${cardId}`);
      yield* Effect.promise(() =>
        dialog.getByRole("button", "Mark as done").click()
      );
      yield* Effect.promise(() =>
        expect.poll(completedAt).toEqual(expect.any(Number))
      );
      yield* Effect.promise(() => browser.keyboard.press("Escape"));
      yield* Effect.promise(() => expect(dialog).toBeHidden());

      const grid = screen.getByRole("main");
      const search = screen.getByRole("combobox");
      yield* Effect.promise(() => search.fill("is:done"));
      yield* Effect.promise(() => search.press("Enter"));
      yield* Effect.promise(() =>
        expect(grid.getByRole("img", "Marked as done")).toBeVisible({
          timeout: 30_000,
        })
      );

      yield* Effect.promise(() => search.fill("is:todo"));
      yield* Effect.promise(() => search.press("Enter"));
      yield* Effect.promise(() =>
        expect(grid.getByText("Nothing left to do.")).toBeVisible()
      );
    })
  ));

test("Undo on the toast works while the card is still open", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const { cardId } = yield* Effect.promise(() =>
        library.client.cards.create({
          content: `https://example.com/undo-open-${Date.now()}`,
        })
      );
      const completedAt = () =>
        runSpec(
          Effect.promise(() => library.client.cards.get(cardId)).pipe(
            Effect.map((value) => value.completedAt ?? null)
          )
        );

      yield* gotoApp(browser, `/?card=${cardId}`);
      const dialog = screen.getByRole("dialog");
      yield* Effect.promise(() =>
        dialog.getByRole("button", "Mark as done").click()
      );
      yield* Effect.promise(() =>
        expect.poll(completedAt).toEqual(expect.any(Number))
      );

      yield* Effect.promise(() => screen.getByRole("button", "Undo").click());

      yield* Effect.promise(() => expect.poll(completedAt).toBeNull());
      yield* Effect.promise(() =>
        expect(dialog.getByRole("button", "Mark as done")).toBeVisible()
      );
    })
  ));

test("an empty to-do smart folder says there is nothing left to do", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const folder = yield* Effect.promise(() =>
        library.client.folders.create({
          name: `Left to read ${Date.now()}`,
          kind: "smart",
          query: "is:todo",
        })
      );
      yield* Effect.gen(function* () {
        yield* gotoApp(browser, `/f/${folder.id}`);
        const grid = screen.getByRole("main");
        yield* Effect.promise(() =>
          expect(grid.getByText("Nothing left to do.")).toBeVisible({
            timeout: 30_000,
          })
        );
      }).pipe(
        Effect.ensuring(
          Effect.gen(function* () {
            yield* Effect.promise(() =>
              library.client.folders.delete(folder.id)
            );
          })
        )
      );
    })
  ));
