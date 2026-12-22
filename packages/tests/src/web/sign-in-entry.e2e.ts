import { Effect } from "effect";
import { effectTest, runSpec } from "../effect/suite";
import {
  appPath,
  appPathname,
  createApiAccount,
  expectVault,
  gotoApp,
  signInWithCookie,
  signUp,
} from "../helpers/app";
import { v1 } from "../helpers/backend";
import { createEmulatorUser, sessionTokenFor } from "../helpers/emulator";
import { E2E_PASSWORD, env, uniqueEmail } from "../helpers/env";
import { capturePageErrors } from "../helpers/page-hooks";
import { describe, expect, test } from "../helpers/test";

const redirectTarget = Effect.fnUntraced(function* (
  path: string,
  accept = "*/*"
) {
  // The path is a fixed test route on the local app.
  // nosemgrep: rules_lgpl_javascript_ssrf_rule-node-ssrf
  const response = yield* Effect.promise(() =>
    fetch(appPath(path), {
      headers: { accept },
      redirect: "manual",
    })
  );
  expect(response.status).toBe(307);
  const location = new URL(
    response.headers.get("location") ?? "",
    appPath(path)
  );
  return `${location.pathname}${location.search}`;
});

describe("Web sign-in entry", () => {
  test("hands every entry page to hosted AuthKit", ({ app, browser, screen }) =>
    runSpec(
      Effect.gen(function* () {
        const pageErrors = yield* capturePageErrors(browser);
        // A page load, or any request that accepts a page, goes straight to
        // hosted AuthKit; one that asks only for another type is refused.
        for (const accept of ["text/html", "*/*"]) {
          expect(
            (yield* redirectTarget("/settings", accept)).startsWith(
              "/user_management/authorize?"
            )
          ).toBe(true);
        }
        const json = yield* Effect.promise(() =>
          fetch(appPath("/settings"), {
            headers: { accept: "application/json" },
            redirect: "manual",
          })
        );
        expect(json.status).toBe(406);
        const { email } = yield* createApiAccount("entry-return");
        yield* gotoApp(browser, "/settings");
        yield* Effect.promise(() =>
          expect(screen.getByLabel("Email")).toBeVisible()
        );
        expect(
          new URL(yield* Effect.promise(() => browser.url())).origin
        ).not.toBe(new URL(env.appUrl).origin);
        yield* Effect.promise(() => app.screenshot("entry-state"));

        // Signing in there comes back through the callback to the page it
        // started from, and tells teakvault.com (script-readable) it's signed in.
        yield* Effect.promise(() => screen.getByLabel("Email").fill(email));
        yield* Effect.promise(() =>
          screen.getByRole("button", "Continue").click()
        );
        yield* Effect.promise(() =>
          screen.getByLabel("Password").fill(E2E_PASSWORD)
        );
        yield* Effect.promise(() =>
          screen.getByRole("button", "Continue").click()
        );
        yield* Effect.promise(() =>
          expect(
            screen.getByRole("heading", "Settings", { level: 1 })
          ).toBeVisible({ timeout: 45_000 })
        );
        expect(appPathname(yield* Effect.promise(() => browser.url()))).toBe(
          "/settings"
        );
        const hint = (yield* Effect.promise(() => browser.cookies())).find(
          (cookie) => cookie.name === "teak_session_hint"
        );
        expect(hint).toMatchObject({ httpOnly: false, value: "1" });
        expect(pageErrors.errors).toEqual([]);
      })
    ));

  effectTest(
    "reaches hosted sign-in while the backend is unreachable",
    ({ browser, screen }) =>
      Effect.gen(function* () {
        yield* Effect.promise(() =>
          browser.route(/\/api\/(app|v1)\//, (route) => route.abort())
        );
        yield* gotoApp(browser, "/sign-in");
        yield* Effect.promise(() =>
          expect(screen.getByLabel("Email")).toBeVisible()
        );
        expect(
          new URL(yield* Effect.promise(() => browser.url())).origin
        ).not.toBe(new URL(env.appUrl).origin);
      })
  );

  effectTest(
    "sends a signed-in visit to sign-in straight to its destination",
    ({ browser, screen }) =>
      Effect.gen(function* () {
        const surface = { browser, screen };
        yield* signUp(surface, "entry");
        const pageErrors = yield* capturePageErrors(browser);
        yield* gotoApp(browser, "/sign-in?next=%2Fsettings");
        yield* Effect.promise(() =>
          expect(
            screen.getByRole("heading", "Settings", { level: 1 })
          ).toBeVisible({ timeout: 45_000 })
        );
        expect(appPathname(yield* Effect.promise(() => browser.url()))).toBe(
          "/settings"
        );
        yield* gotoApp(browser, "/sign-up");
        yield* expectVault(surface);
        expect(appPathname(yield* Effect.promise(() => browser.url()))).toBe(
          "/"
        );
        // A protocol-relative next would leave Teak; it goes home instead.
        yield* gotoApp(browser, "/sign-in?next=%2F%2Fevil.example%2Fsteal");
        yield* expectVault(surface);
        expect(new URL(yield* Effect.promise(() => browser.url())).origin).toBe(
          new URL(env.appUrl).origin
        );
        expect(appPathname(yield* Effect.promise(() => browser.url()))).toBe(
          "/"
        );
        expect(pageErrors.errors).toEqual([]);
      })
  );

  effectTest(
    "a new person's first visit makes their vault, once",
    ({ browser, screen }) =>
      Effect.gen(function* () {
        const email = uniqueEmail("first-visit");
        yield* createEmulatorUser({
          email,
          emailVerified: true,
          password: E2E_PASSWORD,
        });
        const token = yield* sessionTokenFor(email, E2E_PASSWORD);
        const meStatus = v1(token, "GET", "/v1/me").pipe(
          Effect.as(200),
          Effect.catchDefect((error) =>
            Effect.succeed((error as { status?: number }).status ?? 0)
          )
        );
        expect(yield* meStatus).not.toBe(200);
        const bootstraps: string[] = [];
        yield* Effect.promise(() =>
          browser.route(/\/v1\/me\/bootstrap$/, (route) =>
            runSpec(
              Effect.gen(function* () {
                bootstraps.push(route.request.method);
                yield* Effect.promise(() => route.continue());
              })
            )
          )
        );

        yield* signInWithCookie({ browser, screen }, email);
        expect(yield* meStatus).toBe(200);
        expect(yield* v1(token, "GET", "/v1/me")).toMatchObject({
          data: { email },
        });
        expect(bootstraps.filter((method) => method === "POST")).toEqual([
          "POST",
        ]);
      })
  );
});
