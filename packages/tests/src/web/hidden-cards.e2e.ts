import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { gotoApp } from "../helpers/app";
import { expect, generateTestContent, test } from "./fixtures";

test("a secret tag hides a card, Undo brings it back, and #secret shows it", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const hidden = generateTestContent("Hidden card");
      const shown = generateTestContent("Shown card");
      const hiddenId = yield* library.create(hidden);
      yield* library.create(shown);
      const tagsOf = () =>
        runSpec(
          Effect.promise(() => library.client.cards.get(hiddenId)).pipe(
            Effect.map((value) => value.tags)
          )
        );

      yield* gotoApp(browser, "/");
      const grid = screen.getByRole("main");
      const hiddenTile = grid.getByRole("button", `Text: ${hidden}`);
      const shownTile = grid.getByRole("button", `Text: ${shown}`);
      yield* Effect.promise(() =>
        expect(hiddenTile).toBeVisible({ timeout: 30_000 })
      );

      const dialog = yield* library.open(hiddenId);
      yield* Effect.promise(() =>
        dialog.getByRole("textbox", "Add a tag").fill("Secret")
      );
      yield* Effect.promise(() =>
        dialog.getByRole("textbox", "Add a tag").press("Enter")
      );
      yield* Effect.promise(() =>
        expect(
          screen.getByText("Hidden. Search #secret to see it.")
        ).toBeVisible()
      );
      yield* Effect.promise(() =>
        expect(dialog.getByText("Hidden", { exact: true })).toBeVisible()
      );
      yield* Effect.promise(() => expect.poll(tagsOf).toEqual(["secret"]));

      yield* Effect.promise(() => browser.keyboard.press("Escape"));
      yield* Effect.promise(() => expect(dialog).toBeHidden());
      yield* Effect.promise(() => expect(hiddenTile).not.toBeVisible());
      yield* Effect.promise(() => expect(shownTile).toBeVisible());

      yield* Effect.promise(() => screen.getByRole("button", "Undo").click());
      yield* Effect.promise(() => expect.poll(tagsOf).toEqual([]));
      yield* Effect.promise(() => expect(hiddenTile).toBeVisible());

      yield* Effect.promise(() =>
        library.client.cards.update(hiddenId, { tags: ["hidden"] })
      );
      yield* Effect.promise(() => expect(hiddenTile).not.toBeVisible());
      const search = screen.getByRole("combobox");
      yield* Effect.promise(() => search.fill("hidden"));
      yield* Effect.promise(() => search.press("Enter"));
      yield* Effect.promise(() => expect(shownTile).not.toBeVisible());
      yield* Effect.promise(() => expect(hiddenTile).not.toBeVisible());

      yield* Effect.promise(() => search.fill("#hidden"));
      yield* Effect.promise(() => search.press("Enter"));
      yield* Effect.promise(() =>
        expect(screen.getByRole("button", "Remove tag hidden")).toBeVisible()
      );
      yield* Effect.promise(() => expect(hiddenTile).toBeVisible());
      yield* Effect.promise(() => expect(shownTile).not.toBeVisible());
    })
  ));
