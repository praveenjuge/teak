import { Effect } from "effect";
import { effectTest, runSpec } from "../effect/suite";
import { clientFor, createAccount, gotoApp } from "../helpers/app";
import { expect } from "../helpers/test";

effectTest(
  "Empty Trash deletes every card in Trash for good",
  {
    timeout: 180_000,
  },
  ({ browser, screen }) =>
    Effect.gen(function* () {
      const account = yield* createAccount({ browser, screen }, "empty-trash");
      const api = clientFor(account.apiKey ?? "");
      const marker = `emptytrash${Date.now().toString(36)}`;
      const first = yield* Effect.promise(() =>
        api.cards.create({ content: `${marker} first` })
      );
      const second = yield* Effect.promise(() =>
        api.cards.create({ content: `${marker} second` })
      );
      yield* Effect.promise(() => api.cards.delete(first.cardId));
      yield* Effect.promise(() => api.cards.delete(second.cardId));

      yield* gotoApp(browser, "/trash");
      const main = screen.getByRole("main");
      yield* Effect.promise(() =>
        expect(
          main.getByRole("button", `Text: ${marker} first`, { exact: false })
        ).toBeVisible({ timeout: 30_000 })
      );
      yield* Effect.promise(() =>
        expect(
          main.getByRole("button", `Text: ${marker} second`, { exact: false })
        ).toBeVisible()
      );

      const emptyTrash = screen.getByRole("button", "Empty Trash");
      yield* Effect.promise(() =>
        expect(emptyTrash).toBeEnabled({ timeout: 30_000 })
      );
      yield* Effect.promise(() => emptyTrash.click());
      const confirm = screen.getByRole("alertdialog");
      yield* Effect.promise(() =>
        expect(
          confirm.getByText(
            "This permanently deletes 2 cards and their files. This can’t be undone."
          )
        ).toBeVisible()
      );
      yield* Effect.promise(() =>
        confirm.getByRole("button", "Empty Trash").click()
      );

      yield* Effect.promise(() =>
        expect(screen.getByText("Trash is empty.")).toBeVisible({
          timeout: 60_000,
        })
      );
      yield* Effect.promise(() => expect(confirm).toHaveCount(0));
      yield* Effect.promise(() =>
        expect(screen.getByRole("button", "Empty Trash")).toBeDisabled()
      );
      for (const cardId of [first.cardId, second.cardId]) {
        yield* Effect.promise(() =>
          expect
            .poll(() =>
              runSpec(
                Effect.tryPromise(() => api.cards.get(cardId)).pipe(
                  Effect.match({
                    onFailure: () => "gone",
                    onSuccess: () => "found",
                  })
                )
              )
            )
            .toBe("gone")
        );
      }
    })
);
