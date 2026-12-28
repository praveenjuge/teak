import { Effect } from "effect";
import { effectTest, runSpec } from "../effect/suite";
import { apiFetch } from "../helpers/api";
import {
  createAccount,
  deleteAccountViaUi,
  expectHostedSignIn,
  expectSignInRefused,
  expectWrongPassword,
  gotoApp,
  signIn,
} from "../helpers/app";
import { resetPasswordThroughEmail } from "../helpers/emulator";
import { E2E_PASSWORD, env } from "../helpers/env";
import { recordToasts } from "../helpers/page-hooks";
import { describe, expect, test } from "../helpers/test";

let email = "";
let apiKey = "";
let password = E2E_PASSWORD;

describe("account lifecycle", { serial: true, timeout: 180_000 }, () => {
  effectTest("a new account signs up with an API key", ({ browser, screen }) =>
    Effect.gen(function* () {
      const account = yield* createAccount({ browser, screen }, "account");
      email = account.email;
      apiKey = account.apiKey ?? "";
      expect(apiKey).toMatch(/^teakapi_/);
    })
  );

  test("a password reset from the emailed link opens the same vault", ({
    app,
    browser,
    screen,
  }) =>
    runSpec(
      Effect.gen(function* () {
        const surface = { browser, screen };
        yield* Effect.promise(() => app.clearState());
        const nextPassword = `${E2E_PASSWORD}Reset1`;
        yield* resetPasswordThroughEmail(email, nextPassword);
        password = nextPassword;
        yield* expectWrongPassword(surface, email, E2E_PASSWORD);
        yield* signIn(surface, email, nextPassword);
        yield* gotoApp(browser, "/settings");
        yield* Effect.promise(() =>
          expect(screen.getByText(email, { exact: false })).toBeVisible()
        );
      })
    ));

  test("signing out from settings returns to hosted sign-in without crashing", ({
    app,
    browser,
    screen,
  }) =>
    runSpec(
      Effect.gen(function* () {
        const surface = { browser, screen };
        yield* Effect.promise(() => app.clearState());
        yield* signIn(surface, email, password);
        yield* gotoApp(browser, "/settings");
        yield* Effect.promise(() =>
          expect(screen.getByRole("heading", "Settings")).toBeVisible()
        );

        const recorded = yield* recordToasts(browser);

        yield* Effect.promise(() =>
          screen.getByRole("button", "Sign out").click()
        );

        yield* expectHostedSignIn(surface);
        yield* Effect.promise(() =>
          expect(screen.getByText(/couldn't load/i)).toHaveCount(0)
        );
        expect(recorded.toasts).toEqual([]);
        yield* gotoApp(browser, "/settings");
        yield* expectHostedSignIn(surface);
      })
    ));

  test("deleting the account from settings removes its vault and WorkOS user", ({
    app,
    browser,
    screen,
  }) =>
    runSpec(
      Effect.gen(function* () {
        const surface = { browser, screen };
        yield* Effect.promise(() => app.clearState());
        yield* signIn(surface, email, password);
        yield* deleteAccountViaUi(surface, { apiKey, email, password });
        yield* expectSignInRefused(surface, email);
      })
    ));

  effectTest(
    "deleted account credentials are inert",
    Effect.gen(function* () {
      expect(apiKey).toMatch(/^teakapi_/);
      expect((yield* apiFetch("/v1/tags", apiKey)).status).toBe(401);
      expect(
        (yield* Effect.promise(() =>
          fetch(env.mcpUrl, {
            headers: { Authorization: `Bearer ${apiKey}` },
          })
        )).status
      ).toBe(401);
    })
  );
});
