import { Effect } from "effect";
import { effectTest } from "../effect/suite";
import { clientFor, createAccount, gotoApp } from "../helpers/app";
import { expect } from "../helpers/test";

// The dev server compiles each route on its first visit and a freshly pushed
// backend loads each module on its first call. Do both once, signed in and
// alone, before the suites start sharing the runner.
effectTest(
  "signed-in routes and backend modules are warm",
  {
    timeout: 240_000,
  },
  ({ browser, screen }) =>
    Effect.gen(function* () {
      const { apiKey } = yield* createAccount({ browser, screen }, "warmup");
      const { cardId } = yield* Effect.promise(() =>
        clientFor(apiKey ?? "").cards.create({
          content: "Warm-up card",
        })
      );
      yield* gotoApp(browser, `/?card=${cardId}`);
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("dialog").getByRole("textbox", "Markdown content")
        ).toBeVisible()
      );
      for (const path of ["/favorites", "/archive", "/trash"]) {
        yield* gotoApp(browser, path);
        yield* Effect.promise(() =>
          expect(screen.getByRole("combobox")).toBeVisible()
        );
      }
      yield* gotoApp(browser, "/tags");
      yield* Effect.promise(() =>
        expect(screen.getByRole("heading", "Tags", { level: 1 })).toBeVisible()
      );
      yield* gotoApp(browser, "/settings");
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("heading", "Settings", { level: 1 })
        ).toBeVisible()
      );
      for (const [path, title] of [
        ["/settings/plan", "Plan"],
        ["/settings/appearance", "Appearance"],
        ["/settings/integrations", "Integrations"],
        ["/settings/security", "Security"],
        ["/settings/data", "Import & export"],
      ]) {
        yield* gotoApp(browser, path);
        yield* Effect.promise(() =>
          expect(screen.getByRole("heading", title, { level: 2 })).toBeVisible()
        );
      }
    })
);
