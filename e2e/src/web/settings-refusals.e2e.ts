import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { answer, hold, refuse } from "../helpers/answers";
import { appPathname, gotoApp, withoutLive } from "../helpers/app";
import { describe } from "../helpers/test";
import { expect, test } from "./fixtures";

describe("Settings when the backend says no", () => {
  test("a refused account deletion says so, stays signed in, and can be tried again", ({
    browser,
    screen,
    webAccount: _signedIn,
  }) =>
    runSpec(
      Effect.gen(function* () {
        yield* refuse(browser, "DELETE", "/v1/me");
        const { send, waiting } = yield* hold(browser, "DELETE", "/v1/me");
        yield* gotoApp(browser, "/settings/security");
        const open = Effect.promise(() =>
          screen.getByRole("button", "Delete your account").click()
        );
        yield* open;
        const dialog = screen.getByRole("dialog", "Delete account");
        const phrase = dialog.getByRole("textbox");
        const submit = dialog.getByRole("button", "Delete account");
        yield* Effect.promise(() => phrase.fill("delete account now"));
        yield* Effect.promise(() => phrase.press("Enter"));
        // Any capitals and spaces around it are fine; asking twice isn't.
        yield* Effect.promise(() => phrase.fill(" DELETE ACCOUNT "));
        yield* Effect.promise(() => phrase.press("Enter"));
        yield* Effect.promise(() => phrase.press("Enter"));
        yield* Effect.promise(() => expect.poll(() => waiting.length).toBe(1));
        yield* Effect.promise(() => expect(submit).toHaveCount(0));
        send();
        const alert = dialog.getByRole("alert");
        yield* Effect.promise(() =>
          expect(alert).toContainText("Fixture outage")
        );
        yield* Effect.promise(() => expect(submit).toBeEnabled());
        yield* Effect.promise(() =>
          dialog.getByRole("button", "Cancel").click()
        );
        yield* Effect.promise(() => expect(dialog).toBeHidden());
        yield* open;
        yield* Effect.promise(() => expect(dialog).toBeVisible());
        yield* Effect.promise(() => expect(alert).toHaveCount(0));
        yield* gotoApp(browser, "/settings");
        yield* Effect.promise(() =>
          expect(screen.getByRole("button", "Sign out")).toBeVisible()
        );
      })
    ));

  test("Account says who is signed in, and what failed to sign out or load", ({
    browser,
    screen,
    webAccount: _signedIn,
  }) =>
    runSpec(
      Effect.gen(function* () {
        const name = '<img src="invalid">';
        yield* answer(browser, "GET", "/v1/me", (body) => ({
          ...body,
          data: { ...(body.data as object), name },
        }));
        const outage = yield* refuse(browser, "POST", "/session/sign-out");
        yield* gotoApp(browser, "/settings");
        yield* Effect.promise(() =>
          expect(screen.getByText(name)).toBeVisible()
        );
        const signOut = screen.getByRole("button", "Sign out");
        yield* Effect.promise(() => signOut.click());
        yield* Effect.promise(() =>
          expect(
            screen.getByText("Failed to sign out. Please try again.")
          ).toBeVisible()
        );
        yield* Effect.promise(() => expect(signOut).toBeEnabled());
        expect(outage.sent).toHaveLength(1);

        // Closing the shortcuts gives the focus back to what opened them.
        const shortcuts = browser.locator("#shortcuts");
        yield* Effect.promise(() => shortcuts.click());
        yield* Effect.promise(() =>
          expect(screen.getByRole("dialog", "Keyboard shortcuts")).toBeVisible()
        );
        yield* Effect.promise(() => browser.keyboard.press("Escape"));
        yield* Effect.promise(() => expect(shortcuts).toBeFocused());

        const plan = browser.locator('#usage a[href="/app/settings/plan"]');
        yield* Effect.promise(() => plan.click());
        yield* Effect.promise(() =>
          expect
            .poll(() => browser.url().then(appPathname))
            .toBe("/settings/plan")
        );
      })
    ));

  test("a page that can't be read offers to try again", ({
    browser,
    screen,
    webAccount: _signedIn,
  }) =>
    runSpec(
      Effect.gen(function* () {
        const outage = yield* refuse(browser, "GET", "/v1/api-keys", 400);
        yield* withoutLive(browser);
        yield* gotoApp(browser, "/");
        // Opened from the library, so the browser reads it, not the server.
        yield* Effect.promise(() =>
          screen.getByRole("link", "Settings").click()
        );
        const again = screen.getByRole("button", "Try again");
        yield* Effect.promise(() => expect(again).toBeVisible());
        yield* outage.works;
        yield* Effect.promise(() => again.click());
        yield* Effect.promise(() =>
          expect(screen.getByRole("button", "Sign out")).toBeVisible()
        );
      })
    ));
});
