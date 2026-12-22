import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { signUp } from "../helpers/app";
import { seedScenario } from "../helpers/seed";
import { expect, test } from "../helpers/test";

// The account `e2e explore --session explorer` starts in: signed in, with
// the dev sample pack's cards, so there is a library to explore.
test.setup(
  "a signed-in explorer with a sample library",
  {
    sessions: ["explorer"],
  },
  ({ browser, screen, session }) =>
    runSpec(
      Effect.gen(function* () {
        const email = yield* signUp({ browser, screen }, "explorer");
        yield* seedScenario(email, "sample");
        yield* Effect.promise(() => browser.reload());
        yield* Effect.promise(() =>
          expect(screen.getByRole("main")).toBeVisible({ timeout: 30_000 })
        );
        yield* Effect.promise(() => session.save("explorer"));
      })
    )
);
