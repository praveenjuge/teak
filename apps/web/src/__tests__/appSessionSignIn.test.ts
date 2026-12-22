import { expect, mock, test } from "bun:test";
import { isRedirect } from "@tanstack/react-router";

// Start's compiler turns a server function into an RPC; here its handler
// runs directly, signed out.
const requestSession = await import("../server/requestSession");
const start = await import("@tanstack/react-start");
mock.module("@tanstack/react-start", () => ({
  ...start,
  createServerFn: () => ({
    validator: () => ({ handler: (handler: unknown) => handler }),
  }),
}));
mock.module("../server/requestSession", () => ({
  ...requestSession,
  currentSession: () =>
    new requestSession.RequestSession(new Request("http://localhost/app/")),
}));

const { loadAppSession } = await import("../lib/appSession");
const handler = loadAppSession as unknown as (input: {
  data: { pageLoad: boolean; path: string };
}) => Promise<unknown>;

test("a signed-out navigation in the app loads /sign-in as a page", async () => {
  const thrown = await handler({
    data: { pageLoad: false, path: "/?card=abc" },
  }).catch((error: unknown) => error);

  // /sign-in has only a server handler, so the router can't render it in
  // the page: without a page load the person sees "Page not found".
  expect(isRedirect(thrown)).toBe(true);
  expect((thrown as Response & { options: object }).options).toMatchObject({
    href: "/app/sign-in?next=%2F%3Fcard%3Dabc",
    reloadDocument: true,
  });
});
