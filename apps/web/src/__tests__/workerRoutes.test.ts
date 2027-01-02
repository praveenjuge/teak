import { describe, expect, test } from "bun:test";
import { it, runTest } from "@teak/shared/testing/effectTest";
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
  return workerResponse(request, {
    nonce: "nonce",
    session: new RequestSession(request, auth),
  }).pipe(Effect.map(Option.getOrNull));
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
  ])("leave the page %s to the app", (path) =>
    runTest(
      Effect.scoped(
        Effect.gen(function* () {
          expect(yield* visit(path)).toBeNull();
        })
      )
    )
  );

  test.each(["/app/nowhere", "/app/f", "/app/open/a/b", "/app/settings/x"])(
    "answer %s with the 404 page",
    (path) =>
      runTest(
        Effect.scoped(
          Effect.gen(function* () {
            const response = yield* visit(path);
            expect(response?.status).toBe(404);
            expect(
              yield* Effect.promise(async () => response?.text())
            ).toContain("nonce");
          })
        )
      )
  );

  it.live("refuse a method they don't answer", () =>
    Effect.gen(function* () {
      const response = yield* visit("/app/session/token");
      expect(response?.status).toBe(405);
      expect(response?.headers.get("allow")).toBe("POST");
    })
  );

  it.live("a share posted without the service worker reaches the library", () =>
    Effect.gen(function* () {
      const body = new FormData();
      body.set("text", "hello");
      const response = yield* visit("/app/share", { body, method: "POST" });
      expect(response?.status).toBe(303);
      expect(response?.headers.get("location")).toStartWith(`${ORIGIN}/app/`);
    })
  );
});

describe("the page's session", () => {
  it.live("isn't ended for another origin's page", () =>
    Effect.gen(function* () {
      const response = yield* visit("/app/session/sign-out", {
        auth: SIGNED_IN,
        headers: { origin: "https://evil.example" },
        method: "POST",
      });
      expect(response?.status).toBe(403);
    })
  );
});

test("every page prints the address it answers", () => {
  expect(PageRoute.Folder.href({ params: { folderId: "a/b" } })).toBe(
    "/app/f/a%2Fb"
  );
  expect(PageRoute.Everything.href()).toBe("/app/");
});
