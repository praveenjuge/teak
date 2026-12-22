import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import {
  expectVault,
  fillAndSubmitTextCard,
  type gotoApp,
} from "../helpers/app";
import { expect, test } from "./fixtures";

const toast = (browser: Parameters<typeof gotoApp>[0], text: string | RegExp) =>
  browser.locator('[data-slot="toast"]').filter({ hasText: text });

test("folder rules tag a folder's cards with Undo, and file new matching cards", ({
  browser,
  screen,
  webAccount: _signedIn,
}) =>
  runSpec(
    Effect.gen(function* () {
      // Signing up lands on the library; reloading it here can briefly show two
      // composers while the page swaps.
      yield* expectVault({ browser, screen });

      yield* Effect.promise(() =>
        screen.getByRole("link", "Start here").click()
      );
      yield* Effect.promise(() =>
        screen.getByRole("button", "Edit folder").click()
      );
      const dialog = screen.getByRole("dialog", "Edit folder");
      yield* Effect.promise(() =>
        expect(dialog.getByLabel("Add these tags")).toHaveCount(0)
      );
      yield* Effect.promise(() =>
        dialog.getByRole("button", "Add a rule").click()
      );
      yield* Effect.promise(() =>
        expect(dialog.getByLabel("Add these tags")).toBeFocused()
      );
      yield* Effect.promise(() =>
        dialog.getByLabel("Add these tags").fill("onboarding")
      );
      yield* Effect.promise(() => dialog.getByRole("button", "Save").click());
      const updated = toast(browser, /Updated \d+ cards in Start here/);
      yield* Effect.promise(() =>
        expect(updated).toBeVisible({ timeout: 60_000 })
      );
      yield* Effect.promise(() => updated.getByRole("button", "Undo").click());
      yield* Effect.promise(() =>
        expect(
          toast(browser, "Undid the rules run for Start here")
        ).toBeVisible({ timeout: 60_000 })
      );

      // A search that can't be a rule is refused before saving.
      yield* Effect.promise(() =>
        screen.getByRole("button", "Edit folder").click()
      );
      yield* Effect.promise(() =>
        expect(dialog.getByRole("button", "Remove onboarding")).toBeVisible()
      );
      yield* Effect.promise(() =>
        dialog.getByLabel("Auto-file cards that match").fill("mood:calm")
      );
      yield* Effect.promise(() =>
        expect(
          dialog.getByText("Folder rules can't use like: or mood:", {
            exact: false,
          })
        ).toBeVisible()
      );
      yield* Effect.promise(() =>
        expect(dialog.getByRole("button", "Save")).toBeDisabled()
      );
      yield* Effect.promise(() => dialog.getByRole("button", "Cancel").click());

      yield* Effect.promise(() =>
        screen.getByRole("button", "New folder").first().click()
      );
      yield* Effect.promise(() =>
        screen.getByLabel("New folder name").fill("Birds")
      );
      yield* Effect.promise(() =>
        screen.getByLabel("New folder name").press("Enter")
      );
      yield* Effect.promise(() =>
        screen.getByRole("button", "More for Birds").click()
      );
      yield* Effect.promise(() =>
        screen.getByRole("menuitem", "Edit…").click()
      );
      yield* Effect.promise(() =>
        dialog.getByRole("button", "Add a rule").click()
      );
      yield* Effect.promise(() =>
        dialog.getByLabel("Add these tags").fill("birding")
      );
      yield* Effect.promise(() =>
        dialog.getByLabel("Add these tags").press("Enter")
      );
      yield* Effect.promise(() =>
        dialog.getByLabel("Auto-file cards that match").fill("kestrel")
      );
      yield* Effect.promise(() =>
        expect(dialog.getByText("No cards match")).toBeVisible()
      );
      yield* Effect.promise(() => dialog.getByRole("button", "Save").click());
      yield* Effect.promise(() => expect(dialog).toHaveCount(0));

      yield* Effect.promise(() =>
        screen.getByRole("link", "Everything").click()
      );
      yield* expectVault({ browser, screen });
      yield* fillAndSubmitTextCard(
        { browser, screen },
        "A kestrel hovering over the meadow"
      );
      yield* Effect.promise(() => screen.getByRole("link", "Birds").click());
      yield* Effect.promise(() =>
        expect(
          screen.getByPlaceholder("Search Birds", { visible: true })
        ).toBeVisible({
          timeout: 30_000,
        })
      );
      const filed = screen.getByRole(
        "button",
        "Text: A kestrel hovering over the meadow"
      );
      yield* Effect.promise(() =>
        expect(filed).toBeVisible({ timeout: 90_000 })
      );
      yield* Effect.promise(() => filed.click({ timeout: 90_000 }));
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("button", "birding", { exact: true })
        ).toBeVisible()
      );
    })
  ));
