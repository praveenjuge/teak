import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { isRedirect } from "@tanstack/react-router";
import { loadAppSession } from "../lib/appSession";
import { SESSION_PATH } from "../lib/authUrls";

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/app/" }));
afterAll(() => GlobalRegistrator.unregister());

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

const answers = (body: unknown) => {
  globalThis.fetch = ((input: RequestInfo | URL) => {
    expect(new URL(String(input), "http://localhost").pathname).toBe(
      SESSION_PATH
    );
    return Promise.resolve(Response.json(body));
  }) as typeof fetch;
};

test("a signed-out navigation in the app loads /sign-in as a page", async () => {
  answers(null);
  const thrown = await loadAppSession("/?card=abc").catch(
    (error: unknown) => error
  );

  // Only the Worker answers /sign-in, so the router can't render it in the
  // page: without a page load the person sees "Page not found".
  expect(isRedirect(thrown)).toBe(true);
  expect((thrown as Response & { options: object }).options).toMatchObject({
    href: "/app/sign-in?next=%2F%3Fcard%3Dabc",
    reloadDocument: true,
  });
});

test("a signed-in navigation gets the session the Worker answers", async () => {
  const session = { accessToken: "token", locale: "en", userId: "user_1" };
  answers(session);
  expect(await loadAppSession("/tags")).toMatchObject(session);
});
