import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { gotoApp } from "../helpers/app";
import { describe } from "../helpers/test";
import { expect, generateTestContent, test } from "./fixtures";

describe("Composer and settings", () => {
  test("the save shortcut stores the composer note", ({ browser, library }) =>
    runSpec(
      Effect.gen(function* () {
        yield* gotoApp(browser, "/");
        const content = generateTestContent("Shortcut");
        const composer = browser
          .locator('form[data-card-creation-status="ready"]')
          .getByRole("textbox", "Markdown content", { exact: false });
        yield* Effect.promise(() => composer.fill(content));
        yield* Effect.promise(() => composer.press("ControlOrMeta+Enter"));
        yield* Effect.promise(() =>
          expect(
            browser.locator("main p").filter({ hasText: content })
          ).toBeVisible()
        );
        yield* Effect.promise(() => expect(composer).toHaveText(""));
        yield* Effect.promise(() =>
          expect
            .poll(() =>
              runSpec(
                Effect.promise(() =>
                  library.client.cards.list({ include: "content" })
                ).pipe(
                  Effect.map((value) =>
                    value.items.some((card) => card.content === content)
                  )
                )
              )
            )
            .toBe(true)
        );
      })
    ));

  test("account deletion stays locked until the exact phrase is typed", ({
    browser,
    screen,
    webAccount: _signedIn,
  }) =>
    runSpec(
      Effect.gen(function* () {
        yield* gotoApp(browser, "/settings/security");
        yield* Effect.promise(() =>
          screen.getByRole("button", /delete your account/i).click()
        );
        const dialog = screen.getByRole("dialog", "Delete Account", {
          exact: false,
        });
        const confirm = dialog.getByRole("button", "Delete account", {
          exact: false,
        });
        const phrase = dialog.getByLabel('Type "delete account" to proceed', {
          exact: false,
        });
        yield* Effect.promise(() => expect(confirm).toBeDisabled());
        yield* Effect.promise(() => phrase.fill("delete my account"));
        yield* Effect.promise(() => expect(confirm).toBeDisabled());
        yield* Effect.promise(() => phrase.fill("delete account"));
        yield* Effect.promise(() => expect(confirm).toBeEnabled());
        yield* Effect.promise(() => browser.keyboard.press("Escape"));
        yield* Effect.promise(() => expect(dialog).toBeHidden());
        const trigger = screen.getByRole("button", /delete your account/i);
        yield* Effect.promise(() => expect(trigger).toBeFocused());
        yield* Effect.promise(() => trigger.click());
        yield* Effect.promise(() => expect(phrase).toHaveValue(""));
        yield* Effect.promise(() => expect(confirm).toBeDisabled());
        yield* Effect.promise(() =>
          dialog.getByRole("button", "Cancel").click()
        );
        yield* Effect.promise(() => expect(dialog).toBeHidden());
        yield* gotoApp(browser, "/");
        yield* Effect.promise(() =>
          expect(
            screen.getByRole("textbox", "Markdown content", { exact: false })
          ).toBeVisible()
        );
      })
    ));
});
