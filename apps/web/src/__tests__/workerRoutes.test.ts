import { describe, expect, test } from "bun:test";
import { Effect, Option } from "effect";
import { PageRoute } from "../lib/appRoutes";
import { RequestSession } from "../server/requestSession";
import { workerResponse } from "../server/workerRoutes";

const ORIGIN = "http://localhost:3142";
type Auth = RequestSession["auth"];
const SIGNED_IN = {
  accessToken: "token",
  sessionId: "session_1",
  user: { id: "user_1" },
} as Auth;

const visit = (
  path: string,
  { auth, ...init }: RequestInit & { auth?: Auth } = {}
) => {
  const request = new Request(`${ORIGIN}${path}`, init);
  return Effect.runPromise(
    workerResponse(request, {
      nonce: "nonce",
      session: new RequestSession(request, auth),
    }).pipe(Effect.map(Option.getOrNull))
  );
};

describe("the Worker's own routes", () => {
  test.each([
    "/app",
    "/app/",
    "/app/?card=abc",
    "/app/favorites",
    "/app/archive",
    "/app/trash",
    "/app/tags",
    "/app/tags/",
    "/app/f/folder_1",
    "/app/f/a%2Fb",
    "/app/settings",
    "/app/settings/plan",
    "/app/settings/appearance",
    "/app/settings/integrations",
    "/app/settings/security",
    "/app/settings/data",
    "/app/open/card_1",
  ])("leave the page %s to the app", async (path) => {
    expect(await visit(path)).toBeNull();
  });

  test.each(["/app/nowhere", "/app/f", "/app/open/a/b", "/app/settings/x"])(
    "answer %s with the 404 page",
    async (path) => {
      const response = await visit(path);
      expect(response?.status).toBe(404);
      expect(await response?.text()).toContain("nonce");
    }
  );

  test("refuse a method they don't answer", async () => {
    const response = await visit("/app/session/token");
    expect(response?.status).toBe(405);
    expect(response?.headers.get("allow")).toBe("POST");
  });

  test("a share posted without the service worker reaches the library", async () => {
    const body = new FormData();
    body.set("text", "hello");
    const response = await visit("/app/share", { body, method: "POST" });
    expect(response?.status).toBe(303);
    expect(response?.headers.get("location")).toStartWith(`${ORIGIN}/app/`);
  });
});

describe("the page's session", () => {
  test("is null signed out, and never cached", async () => {
    const response = await visit("/app/session");
    expect(await response?.json()).toBeNull();
    expect(response?.headers.get("cache-control")).toBe("no-store");
  });

  test("carries the language's messages and the sidebar the person left", async () => {
    const read = async (cookie: string) =>
      await (
        await visit("/app/session", { auth: SIGNED_IN, headers: { cookie } })
      )?.json();
    const english = await read("");
    expect(english).toMatchObject({ locale: "en", userId: "user_1" });
    expect(english).not.toHaveProperty("messages");
    expect(await read("teak-locale=de; sidebar_state=false")).toMatchObject({
      locale: "de",
      messages: expect.any(Object),
      sidebar: { defaultOpen: false },
    });
  });

  test("isn't ended for another origin's page", async () => {
    const response = await visit("/app/session/sign-out", {
      auth: SIGNED_IN,
      headers: { origin: "https://evil.example" },
      method: "POST",
    });
    expect(response?.status).toBe(403);
  });
});

test("every page prints the address it answers", () => {
  expect(PageRoute.Folder.href({ params: { folderId: "a/b" } })).toBe(
    "/app/f/a%2Fb"
  );
  expect(PageRoute.Everything.href()).toBe("/app");
});
