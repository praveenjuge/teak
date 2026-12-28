import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { answer, hold, refuse } from "../helpers/answers";
import { openSecurity } from "../helpers/app";
import { recordCopies } from "../helpers/page-hooks";
import { describe, type Screen } from "../helpers/test";
import { expect, test } from "./fixtures";

const ADDRESS = "save@in.teakvault.com";

const emailIn = (screen: Screen) => {
  const region = screen.getByRole("region", "Save by email");
  return {
    alert: region.getByRole("alert"),
    region,
    toggle: region.getByRole("switch", "Save by email"),
  };
};

// `16-email-in` sends real mail; this is the switch around it.
describe("Settings: Save by email", () => {
  test("the switch asks once, says when it was refused, and shows the address to copy", ({
    browser,
    screen,
    webAccount: _signedIn,
  }) =>
    runSpec(
      Effect.gen(function* () {
        const { copies } = yield* recordCopies(browser);
        const outage = yield* refuse(browser, "PUT", "/v1/email-saving");
        yield* openSecurity({ browser, screen }, "API keys");
        const { alert, region, toggle } = emailIn(screen);
        yield* Effect.promise(() =>
          expect(toggle).toHaveAttribute("aria-checked", "false")
        );
        yield* Effect.promise(() =>
          expect(region.getByText(ADDRESS)).toHaveCount(0)
        );
        yield* Effect.promise(() => toggle.click());
        yield* Effect.promise(() =>
          expect(alert).toHaveText("Couldn't update Save by email. Try again.")
        );
        yield* Effect.promise(() => expect(toggle).toBeEnabled());
        yield* outage.works;

        const { send, waiting } = yield* hold(
          browser,
          "PUT",
          "/v1/email-saving"
        );
        yield* Effect.promise(() => toggle.dblclick());
        yield* Effect.promise(() => expect(toggle).toBeDisabled());
        yield* Effect.promise(() => expect(alert).toHaveCount(0));
        yield* Effect.promise(() => expect.poll(() => waiting.length).toBe(1));
        send();
        yield* Effect.promise(() =>
          expect(region.getByText(ADDRESS)).toBeVisible()
        );
        yield* Effect.promise(() =>
          expect(toggle).toHaveAttribute("aria-checked", "true")
        );
        expect(waiting).toHaveLength(0);
        yield* Effect.promise(() =>
          region.getByRole("button", "Copy address").click()
        );
        yield* Effect.promise(() =>
          expect.poll(() => runSpec(copies)).toEqual([ADDRESS])
        );
      })
    ));

  test("an unverified sign-in email can turn it off but not on", ({
    browser,
    screen,
    webAccount: _signedIn,
  }) =>
    runSpec(
      Effect.gen(function* () {
        let enabled = false;
        yield* answer(browser, "GET", "/v1/email-saving", (body) => ({
          ...body,
          enabled,
          senderVerified: false,
        }));
        yield* openSecurity({ browser, screen }, "API keys");
        const { region, toggle } = emailIn(screen);
        yield* Effect.promise(() =>
          expect(region).toContainText("Verify your sign-in email,")
        );
        yield* Effect.promise(() => expect(toggle).toBeDisabled());

        enabled = true;
        yield* openSecurity({ browser, screen }, "API keys");
        yield* Effect.promise(() =>
          expect(region).toContainText(
            "Mail isn't saved until you verify your sign-in email,"
          )
        );
        yield* Effect.promise(() =>
          expect(region).not.toContainText("Send from")
        );
        yield* Effect.promise(() => expect(toggle).toBeEnabled());
      })
    ));
});
