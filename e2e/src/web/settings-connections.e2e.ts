import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { pretend, refuse } from "../helpers/answers";
import { expectHostedSignIn, openSecurity, withoutLive } from "../helpers/app";
import { describe } from "../helpers/test";
import { expect, test } from "./fixtures";

const raycast = (consentId: string) => ({
  clientId: "client_RAYCAST",
  connectedAt: 1,
  consentId,
  lastUsedAt: 2,
  name: "Raycast",
});

describe("Settings: devices and connected apps", () => {
  test("one device signs out alone, and this one signs out of the app", ({
    browser,
    screen,
    webAccount: _signedIn,
  }) =>
    runSpec(
      Effect.gen(function* () {
        yield* openSecurity({ browser, screen });
        const devices = screen
          .getByRole("region", "Devices")
          .getByRole("listitem");
        yield* Effect.promise(() =>
          expect(devices.nth(1)).toBeVisible({ timeout: 30_000 })
        );
        const before = yield* Effect.promise(() => devices.count());
        const dialog = screen.getByRole("alertdialog");
        const signOut = (index: number) =>
          Effect.promise(() =>
            devices
              .nth(index)
              .getByRole("button", /^Sign out/)
              .click()
          );
        const choose = (name: string) =>
          Effect.promise(() => dialog.getByRole("button", name).click());

        yield* signOut(1);
        yield* choose("Cancel");
        yield* Effect.promise(() => expect(dialog).toHaveCount(0));
        yield* Effect.promise(() => expect(devices).toHaveCount(before));
        yield* signOut(1);
        yield* choose("Sign out");
        yield* Effect.promise(() => expect(devices).toHaveCount(before - 1));
        // The row that took its place has the focus.
        yield* Effect.promise(() =>
          expect(
            devices
              .nth(Math.min(1, before - 2))
              .getByRole("button", /^Sign out/)
          ).toBeFocused()
        );

        yield* signOut(0);
        yield* Effect.promise(() =>
          expect(dialog).toContainText("Sign out of this device?")
        );
        yield* choose("Sign out");
        yield* expectHostedSignIn({ browser, screen });
      })
    ));

  test("connected apps recover from an outage, page on, and disconnect one at a time", ({
    browser,
    screen,
    webAccount: _signedIn,
  }) =>
    runSpec(
      Effect.gen(function* () {
        // A 5xx is read again by itself, so this is one the person retries.
        const outage = yield* refuse(browser, "GET", "/v1/connections*", 400);
        yield* withoutLive(browser);
        yield* openSecurity({ browser, screen });
        const apps = screen.getByRole("region", "Connected apps");
        yield* Effect.promise(() =>
          expect(
            apps.getByText("Could not load apps. Please try again.")
          ).toBeVisible({ timeout: 30_000 })
        );
        yield* outage.works;
        // A page of apps the person has already disconnected, then two
        // installations of one app.
        yield* pretend(browser, "GET", "/v1/connections*", {
          json: { items: [], pageInfo: { hasMore: true, nextCursor: "next" } },
        });
        yield* pretend(browser, "GET", "/v1/connections?*cursor=next*", {
          json: {
            items: [raycast("app_consent_A"), raycast("app_consent_B")],
            pageInfo: { hasMore: false, nextCursor: null },
          },
        });
        yield* Effect.promise(() =>
          apps.getByRole("button", "Try again").click()
        );
        yield* Effect.promise(() =>
          apps.getByRole("button", "Show more apps").click()
        );
        const disconnect = apps.getByRole("button", "Disconnect Raycast");
        yield* Effect.promise(() => expect(disconnect).toHaveCount(2));

        const confirm = Effect.promise(() => disconnect.first().click()).pipe(
          Effect.andThen(
            Effect.promise(() =>
              screen
                .getByRole("alertdialog", "Disconnect Raycast?")
                .getByRole("button", "Disconnect")
                .click()
            )
          )
        );
        const refused = yield* refuse(browser, "DELETE", "/v1/connections/*");
        yield* confirm;
        const problem = apps.getByText(
          "Could not update this connection. Please try again."
        );
        yield* Effect.promise(() => expect(problem).toBeVisible());
        yield* Effect.promise(() => expect(disconnect).toHaveCount(2));
        yield* refused.works;
        yield* pretend(browser, "DELETE", "/v1/connections/app_consent_A", {
          json: null,
        });
        yield* confirm;
        yield* Effect.promise(() => expect(disconnect).toHaveCount(1));
        yield* Effect.promise(() => expect(problem).toHaveCount(0));
      })
    ));
});
