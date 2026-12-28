import { Effect } from "effect";
import { effectTest, runSpec } from "../effect/suite";
import {
  clientFor,
  createAccount,
  fillAndSubmitTextCard,
  gotoApp,
} from "../helpers/app";
import { expect } from "../helpers/test";

effectTest(
  "signup, create, and search",
  { timeout: 180_000 },
  ({ browser, screen }) =>
    Effect.gen(function* () {
      const surface = { browser, screen };
      const account = yield* createAccount(surface, "matrix", {
        hostedSignIn: true,
      });
      const marker = `matrix-${Date.now()}`;
      yield* gotoApp(browser, "/");
      yield* Effect.promise(() =>
        expect(
          screen
            .getByRole("main")
            .getByText(
              "Welcome to Teak, a home for everything that inspires you",
              {
                exact: false,
              }
            )
            .first()
        ).toBeVisible()
      );
      yield* fillAndSubmitTextCard(surface, marker);
      const api = clientFor(account.apiKey ?? "");
      yield* Effect.promise(() =>
        expect
          .poll(
            () =>
              runSpec(
                Effect.promise(() => api.cards.search({ query: marker })).pipe(
                  Effect.map((value) =>
                    value.items.some((card) => card.content === marker)
                  )
                )
              ),
            { timeout: 30_000, interval: 1000 }
          )
          .toBe(true)
      );
      const savedCard = screen.getByRole("main").getByText(marker).first();
      yield* Effect.promise(() => expect(savedCard).toBeVisible());
      const search = screen.getByPlaceholder("Search everything");
      if (!(yield* Effect.promise(() => search.isVisible()))) {
        yield* Effect.promise(() =>
          screen.getByRole("button", "Search").click()
        );
      }
      yield* Effect.promise(() => search.fill(`${marker}-missing`));
      yield* Effect.promise(() => expect(savedCard).toBeHidden());
      yield* Effect.promise(() =>
        expect(screen.getByText(/nothing found/i)).toBeVisible()
      );
      yield* Effect.promise(() => search.fill(marker));
      yield* Effect.promise(() => expect(savedCard).toBeVisible());
    })
);
