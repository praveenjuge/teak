import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { hold, refuse } from "../helpers/answers";
import { apiStatus, openSecurity } from "../helpers/app";
import { pressWhileComposing, recordCopies } from "../helpers/page-hooks";
import { describe, type Screen } from "../helpers/test";
import { expect, test } from "./fixtures";

const keysOf = (screen: Screen) => {
  const region = screen.getByRole("region", "API keys");
  const naming = screen.getByRole("dialog", "Create key");
  const made = screen.getByRole("dialog", "Copy your new key now");
  return {
    /** Opens the dialog that names a key. */
    create: region.getByRole("button", "Create key"),
    made,
    name: naming.getByLabel("Name (optional)"),
    naming,
    region,
    revealed: made.getByLabel("New API key"),
    submit: naming.getByRole("button", "Create key"),
    row: (name: string) =>
      region.getByRole("listitem").filter({ hasText: name }),
    status: (text: string) => region.getByText(text),
  };
};

describe("Settings: API keys", () => {
  test("a new key is named, shown once, copied, and works", ({
    browser,
    screen,
    webAccount: _signedIn,
  }) =>
    runSpec(
      Effect.gen(function* () {
        const { copies } = yield* recordCopies(browser);
        yield* openSecurity({ browser, screen }, "API keys");
        const keys = keysOf(screen);
        yield* Effect.promise(() => expect(keys.create).toBeEnabled());
        yield* Effect.promise(() =>
          expect(
            keys.region.getByRole("button", "Revoke all keys")
          ).toHaveCount(0)
        );

        yield* Effect.promise(() => keys.create.click());
        yield* Effect.promise(() => expect(keys.name).toBeFocused());
        yield* Effect.promise(() => keys.name.fill("  Notes  "));
        // The Enter that ends a word in a Japanese keyboard isn't one to save.
        yield* Effect.promise(() => keys.name.focus());
        yield* pressWhileComposing(browser, "Enter");
        yield* Effect.promise(() => expect(keys.submit).toBeEnabled());
        yield* Effect.promise(() => expect(keys.name).toHaveValue("  Notes  "));
        yield* Effect.promise(() => keys.name.press("Enter"));
        yield* Effect.promise(() =>
          expect(keys.revealed).toHaveValue(/^teakapi_/)
        );
        const secret = yield* Effect.promise(() => keys.revealed.inputValue());
        yield* Effect.promise(() =>
          keys.made.getByRole("button", "Copy").click()
        );
        yield* Effect.promise(() =>
          expect(keys.made.getByText("API key copied.")).toBeVisible()
        );
        expect(yield* copies).toEqual([secret]);
        // Focusing the new key selects all of it, for copying by hand.
        yield* Effect.promise(() => keys.revealed.focus());
        yield* Effect.promise(() =>
          expect
            .poll(() =>
              browser.evaluate(() => {
                const field = document.activeElement as HTMLInputElement;
                return field.value.slice(
                  field.selectionStart ?? 0,
                  field.selectionEnd ?? 0
                );
              })
            )
            .toBe(secret)
        );
        // The secret is never written into the page's HTML.
        expect(
          yield* Effect.promise(() =>
            browser.evaluate(() => document.documentElement.outerHTML)
          )
        ).not.toContain(secret);
        // It shows only once, so a stray press outside doesn't close it.
        yield* Effect.promise(() => browser.mouse.move(5, 5));
        yield* Effect.promise(() => browser.mouse.down());
        yield* Effect.promise(() => browser.mouse.up());
        yield* Effect.promise(() => expect(keys.revealed).toBeVisible());
        yield* Effect.promise(() =>
          keys.made.getByRole("button", "Done").click()
        );
        yield* Effect.promise(() => expect(keys.revealed).toHaveCount(0));
        yield* Effect.promise(() => expect(keys.create).toBeFocused());
        yield* Effect.promise(() =>
          expect(
            keys.region.getByRole(
              "button",
              /^Revoke Notes, teakapi_\S+, created \w{3} \d{1,2}, \d{4}$/
            )
          ).toBeVisible()
        );
        expect(yield* apiStatus(secret)).toBe(200);

        yield* openSecurity({ browser, screen }, "API keys");
        yield* Effect.promise(() => expect(keys.row("Notes")).toBeVisible());
        yield* Effect.promise(() => expect(keys.revealed).toHaveCount(0));

        // With the last key gone, the focus goes to making a new one.
        yield* Effect.promise(() =>
          keys.region.getByRole("button", /^Revoke Notes,/).click()
        );
        yield* Effect.promise(() =>
          screen
            .getByRole("alertdialog", "Revoke this API key?")
            .getByRole("button", "Revoke key")
            .click()
        );
        yield* Effect.promise(() => expect(keys.create).toBeFocused());
        expect(yield* apiStatus(secret)).toBe(401);
      })
    ));

  test("revoking and regenerating ask first and touch only their key", ({
    browser,
    screen,
    webAccount: _signedIn,
  }) =>
    runSpec(
      Effect.gen(function* () {
        yield* openSecurity({ browser, screen }, "API keys");
        const keys = keysOf(screen);
        const { revealed } = keys;
        const done = Effect.gen(function* () {
          yield* Effect.promise(() => expect(revealed).toBeVisible());
          const secret = yield* Effect.promise(() => revealed.inputValue());
          yield* Effect.promise(() =>
            keys.made.getByRole("button", "Done").click()
          );
          yield* Effect.promise(() => expect(keys.made).toHaveCount(0));
          return secret;
        });
        const make = Effect.fnUntraced(function* (name: string) {
          yield* Effect.promise(() => keys.create.click());
          yield* Effect.promise(() => keys.name.fill(name));
          yield* Effect.promise(() => keys.submit.click());
          const secret = yield* done;
          // Not "Revoke all keys", which appears beside it with the second.
          yield* Effect.promise(() => expect(keys.create).toBeFocused());
          return secret;
        });
        const secrets: Record<string, string> = {};
        for (const name of ["One", "Two", "Three"]) {
          secrets[name] = yield* make(name);
        }
        const button = (action: string, name: string) =>
          keys.region.getByRole("button", new RegExp(`^${action} ${name},`));
        const ask = (action: string, name: string) =>
          Effect.promise(() => button(action, name).click());
        const confirm = (title: string, choice: string) =>
          Effect.promise(() =>
            screen
              .getByRole("alertdialog", title)
              .getByRole("button", choice)
              .click()
          );

        yield* ask("Revoke", "Two");
        yield* confirm("Revoke this API key?", "Cancel");
        yield* Effect.promise(() => expect(keys.row("Two")).toBeVisible());
        expect(yield* apiStatus(secrets.Two)).toBe(200);

        // A refused write says so and leaves the key as it was.
        const outage = yield* refuse(browser, "DELETE", "/v1/api-keys/*");
        yield* ask("Revoke", "Two");
        yield* confirm("Revoke this API key?", "Revoke key");
        yield* Effect.promise(() =>
          expect(keys.region.getByRole("alert")).toHaveText(
            "Could not update your API keys. Please try again."
          )
        );
        yield* Effect.promise(() =>
          expect(button("Revoke", "Two")).toBeEnabled()
        );
        yield* outage.works;

        // On a slow connection the list still has the old key by then.
        const list = yield* hold(browser, "GET", "/v1/api-keys");
        yield* ask("Regenerate", "One");
        yield* confirm("Regenerate this API key?", "Regenerate key");
        yield* Effect.promise(() =>
          expect(
            keys.made.getByText("API key regenerated. Copy the new key now.")
          ).toBeVisible()
        );
        const regenerated = yield* done;
        expect(regenerated).toMatch(/^teakapi_/);
        expect(regenerated === secrets.One).toBe(false);
        expect(yield* apiStatus(regenerated)).toBe(200);
        yield* Effect.promise(() =>
          expect(button("Regenerate", "One")).toBeFocused()
        );
        yield* Effect.promise(() => expect(keys.row("One")).toHaveCount(1));
        list.send();
        yield* Effect.promise(() =>
          browser.unroute({ method: "GET", url: "**/v1/api-keys" })
        );

        // The new key's row comes first once the list is read again.
        yield* Effect.promise(() =>
          expect(keys.region.getByRole("listitem").first()).toContainText("One")
        );
        yield* Effect.promise(() =>
          expect(button("Regenerate", "One")).toBeFocused()
        );

        // The row that takes a revoked key's place gets the focus.
        const names = (yield* Effect.promise(() =>
          keys.region.getByRole("listitem").allTextContents()
        )).map((text) => /One|Two|Three/.exec(text)?.[0] ?? "");
        const [first, middle, last] = names;
        yield* ask("Revoke", middle);
        yield* confirm("Revoke this API key?", "Revoke key");
        yield* Effect.promise(() =>
          expect(button("Revoke", last)).toBeFocused()
        );
        yield* ask("Revoke", last);
        yield* confirm("Revoke this API key?", "Revoke key");
        yield* Effect.promise(() =>
          expect(button("Revoke", first)).toBeFocused()
        );

        // A fifth key: the backend refuses a sixth in the same minute.
        yield* make("Four");
        yield* Effect.promise(() =>
          keys.region.getByRole("button", "Revoke all keys").click()
        );
        yield* confirm("Revoke all API keys?", "Revoke all keys");
        yield* Effect.promise(() =>
          expect(keys.status("All API keys revoked.")).toBeVisible()
        );
        yield* Effect.promise(() =>
          expect(keys.region.getByRole("listitem")).toHaveCount(0)
        );
      })
    ));
});
