import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { gotoApp, reloadApp } from "../helpers/app";
import { describe } from "../helpers/test";
import { expect, test } from "./fixtures";

const FREE_LIMIT = 200;

describe("Settings: plan and devices", () => {
  test("Plan shows the free plan and counts each new card", ({
    browser,
    screen,
    library,
  }) =>
    runSpec(
      Effect.gen(function* () {
        yield* gotoApp(browser, "/settings/plan");
        const current = screen.getByRole("region", "Current plan");
        yield* Effect.promise(() =>
          expect(current.getByText("Free Plan")).toBeVisible({
            timeout: 30_000,
          })
        );
        const used = current.getByText(/^\d+ of 200 cards$/);
        yield* Effect.promise(() => expect(used).toBeVisible());
        const before = Number.parseInt(
          (yield* Effect.promise(() => used.textContent())) ?? "",
          10
        );
        yield* Effect.promise(() =>
          expect(
            current.getByText(`${FREE_LIMIT - before} cards left`)
          ).toBeVisible()
        );
        yield* Effect.promise(() =>
          expect(current.getByRole("progressbar", "Cards used")).toBeVisible()
        );
        yield* Effect.promise(() =>
          expect(
            screen
              .getByRole("region", "Upgrade to Pro")
              .getByRole("button", "Continue to checkout")
          ).toBeVisible()
        );

        yield* library.create(`plan-usage ${Date.now()}`);
        yield* reloadApp(browser);
        yield* Effect.promise(() =>
          expect(current.getByText(`${before + 1} of 200 cards`)).toBeVisible({
            timeout: 30_000,
          })
        );
        yield* Effect.promise(() =>
          expect(
            current.getByText(`${FREE_LIMIT - before - 1} cards left`)
          ).toBeVisible()
        );
      })
    ));

  test("Devices lists this browser first and signs out the others", ({
    browser,
    screen,
    webAccount: _signedIn,
  }) =>
    runSpec(
      Effect.gen(function* () {
        yield* gotoApp(browser, "/settings/security");
        const devices = screen
          .getByRole("region", "Devices")
          .getByRole("list", "Devices");
        // Signing up also opened sessions outside this browser.
        yield* Effect.promise(() =>
          expect(devices.getByRole("listitem").nth(1)).toBeVisible({
            timeout: 30_000,
          })
        );
        const first = devices.getByRole("listitem").first();
        yield* Effect.promise(() =>
          expect(first.getByText("This device")).toBeVisible()
        );
        yield* Effect.promise(() =>
          expect(first.getByText(/^(Signed in|Last active) /)).toBeVisible()
        );
        yield* Effect.promise(() =>
          expect(
            first.getByRole("button", /^Sign out .+ \(this device\)$/)
          ).toBeVisible()
        );

        yield* Effect.promise(() =>
          screen.getByRole("button", "Sign out other devices").click()
        );
        const confirm = screen.getByRole(
          "alertdialog",
          "Sign out all other devices?"
        );
        yield* Effect.promise(() =>
          expect(
            confirm.getByText("This device stays signed in.", { exact: false })
          ).toBeVisible()
        );
        yield* Effect.promise(() =>
          confirm.getByRole("button", "Sign out other devices").click()
        );
        yield* Effect.promise(() =>
          expect(devices.getByRole("listitem")).toHaveCount(1, {
            timeout: 15_000,
          })
        );
        yield* Effect.promise(() =>
          expect(
            screen.getByText(/^Signed out \d+ other devices?\.$/)
          ).toBeVisible()
        );
        yield* Effect.promise(() =>
          expect(
            screen.getByRole("button", "Sign out other devices")
          ).toHaveCount(0)
        );

        yield* reloadApp(browser);
        yield* Effect.promise(() =>
          expect(devices.getByRole("listitem")).toHaveCount(1, {
            timeout: 30_000,
          })
        );
        yield* Effect.promise(() =>
          expect(devices.getByText("This device")).toBeVisible()
        );
      })
    ));
});
