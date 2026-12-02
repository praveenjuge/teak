import { appPath, expectVault, gotoApp, signUp } from "../helpers/app";
import { env } from "../helpers/env";
import { capturePageErrors, routeConvexSocket } from "../helpers/page-hooks";
import { describe, expect, test } from "../helpers/test";

const redirectTarget = async (path: string, accept = "*/*") => {
  // The path is a fixed test route on the local app.
  // nosemgrep: rules_lgpl_javascript_ssrf_rule-node-ssrf
  const response = await fetch(appPath(path), {
    headers: { accept },
    redirect: "manual",
  });
  expect(response.status).toBe(307);
  const location = new URL(
    response.headers.get("location") ?? "",
    appPath(path)
  );
  return `${location.pathname}${location.search}`;
};

describe("Web sign-in entry", () => {
  test("hands every entry page to hosted AuthKit", async ({
    app,
    browser,
    screen,
  }) => {
    const pageErrors = await capturePageErrors(browser);
    // A page load, or any request that accepts a page, goes straight to
    // hosted AuthKit; one that asks only for another type is refused.
    for (const accept of ["text/html", "*/*"]) {
      expect(
        (await redirectTarget("/settings", accept)).startsWith(
          "/user_management/authorize?"
        )
      ).toBe(true);
    }
    const json = await fetch(appPath("/settings"), {
      headers: { accept: "application/json" },
      redirect: "manual",
    });
    expect(json.status).toBe(406);
    await gotoApp(browser, "/settings");
    await expect(screen.getByLabel("Email")).toBeVisible();
    expect(new URL(await browser.url()).origin).not.toBe(
      new URL(env.appUrl).origin
    );
    await app.screenshot("entry-state");
    expect(pageErrors.errors).toEqual([]);
  });

  test("reaches hosted sign-in while the backend is unreachable", async ({
    browser,
    screen,
  }) => {
    await routeConvexSocket(browser, { unreachable: true });
    await browser.route(/\/app\//, (route) => route.abort());
    await gotoApp(browser, "/sign-in");
    await expect(screen.getByLabel("Email")).toBeVisible();
    expect(new URL(await browser.url()).origin).not.toBe(
      new URL(env.appUrl).origin
    );
  });

  test("sends a signed-in visit to sign-in straight to its destination", async ({
    browser,
    screen,
  }) => {
    const surface = { browser, screen };
    await signUp(surface, "entry");
    const pageErrors = await capturePageErrors(browser);
    await gotoApp(browser, "/sign-in?next=%2Fsettings");
    await expect(
      screen.getByRole("heading", "Settings", { level: 1 })
    ).toBeVisible({ timeout: 45_000 });
    expect(new URL(await browser.url()).pathname).toBe("/settings");
    await gotoApp(browser, "/sign-up");
    await expectVault(surface);
    expect(new URL(await browser.url()).pathname).toBe("/");
    expect(pageErrors.errors).toEqual([]);
  });
});
