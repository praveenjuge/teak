import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { refuse } from "../helpers/answers";
import { apiStatus, openSecurity } from "../helpers/app";
import { recordCopies } from "../helpers/page-hooks";
import { describe, type Screen } from "../helpers/test";
import { expect, test } from "./fixtures";

const keysOf = (screen: Screen) => {
  const region = screen.getByRole("region", "API keys");
  return {
    create: region.getByRole("button", "Create key"),
    name: region.getByLabel("Name for a new key (optional)"),
    region,
    revealed: region.getByLabel("New API key"),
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

        yield* Effect.promise(() => keys.name.fill("  Notes  "));
        // The Enter that ends a word in a Japanese keyboard isn't one to save.
        yield* Effect.promise(() => keys.name.focus());
        yield* Effect.promise(() =>
          browser.evaluate(() => {
            document.activeElement?.dispatchEvent(
              new KeyboardEvent("keydown", {
                bubbles: true,
                isComposing: true,
                key: "Enter",
              })
            );
            return null;
          })
        );
        yield* Effect.promise(() => expect(keys.create).toBeEnabled());
        yield* Effect.promise(() => expect(keys.name).toHaveValue("  Notes  "));
        yield* Effect.promise(() => keys.name.press("Enter"));
        yield* Effect.promise(() =>
          expect(keys.revealed).toHaveValue(/^teakapi_/)
        );
        const secret = yield* Effect.promise(() => keys.revealed.inputValue());
        yield* Effect.promise(() => expect(keys.name).toHaveValue(""));
        yield* Effect.promise(() =>
          expect(
            keys.region.getByRole(
              "button",
              /^Revoke Notes, teakapi_\S+, created \w{3} \d{1,2}, \d{4}$/
            )
          ).toBeVisible()
        );
        expect(yield* apiStatus(secret)).toBe(200);
        // The secret is never written into the page's HTML.
        expect(
          yield* Effect.promise(() =>
            browser.evaluate(() => document.documentElement.outerHTML)
          )
        ).not.toContain(secret);

        yield* Effect.promise(() =>
          keys.region.getByRole("button", "Copy").click()
        );
        yield* Effect.promise(() =>
          expect(keys.status("API key copied.")).toBeVisible()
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

        yield* openSecurity({ browser, screen }, "API keys");
        yield* Effect.promise(() => expect(keys.row("Notes")).toBeVisible());
        yield* Effect.promise(() => expect(keys.revealed).toHaveCount(0));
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
        const secrets: Record<string, string> = {};
        for (const [index, name] of ["One", "Two", "Three"].entries()) {
          yield* Effect.promise(() => keys.name.fill(name));
          yield* Effect.promise(() => keys.create.click());
          yield* Effect.promise(() => expect(revealed).toHaveCount(index + 1));
          secrets[name] = yield* Effect.promise(() =>
            revealed.first().inputValue()
          );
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

        yield* ask("Regenerate", "One");
        yield* confirm("Regenerate this API key?", "Regenerate key");
        yield* Effect.promise(() =>
          expect(
            keys.status("API key regenerated. Copy the new key now.")
          ).toBeVisible()
        );
        yield* Effect.promise(() => expect(revealed).toHaveCount(3));
        const shown: string[] = [];
        for (const field of yield* Effect.promise(() => revealed.all())) {
          shown.push(yield* Effect.promise(() => field.inputValue()));
        }
        expect(shown.slice(1)).toEqual([secrets.Three, secrets.Two]);
        expect(shown[0]).toMatch(/^teakapi_/);
        expect(shown[0] === secrets.One).toBe(false);
        expect(yield* apiStatus(shown[0] ?? "")).toBe(200);

        // The new key's row comes first once the list is read again.
        yield* Effect.promise(() =>
          expect(keys.region.getByRole("listitem").first()).toContainText("One")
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
        yield* Effect.promise(() => expect(revealed).toHaveCount(2));
        yield* ask("Revoke", last);
        yield* confirm("Revoke this API key?", "Revoke key");
        yield* Effect.promise(() =>
          expect(button("Revoke", first)).toBeFocused()
        );
        yield* ask("Revoke", first);
        yield* confirm("Revoke this API key?", "Revoke key");
        yield* Effect.promise(() => expect(keys.create).toBeFocused());
        yield* Effect.promise(() => expect(revealed).toHaveCount(0));

        yield* Effect.promise(() => keys.create.click());
        yield* Effect.promise(() => expect(revealed).toHaveCount(1));
        yield* Effect.promise(() =>
          keys.region.getByRole("button", "Revoke all keys").click()
        );
        yield* confirm("Revoke all API keys?", "Revoke all keys");
        yield* Effect.promise(() =>
          expect(keys.status("All API keys revoked.")).toBeVisible()
        );
        yield* Effect.promise(() => expect(revealed).toHaveCount(0));
        yield* Effect.promise(() =>
          expect(keys.region.getByRole("listitem")).toHaveCount(0)
        );
      })
    ));
});
