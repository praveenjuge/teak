import { Effect } from "effect";
import { effectTest } from "../effect/suite";
import { apiFetch } from "../helpers/api";
import {
  appHref,
  clientFor,
  createAccount,
  createApiAccount,
  generateApiKey,
  gotoApp,
  revokeVisibleKey,
} from "../helpers/app";
import { expect } from "../helpers/test";

effectTest(
  "cross-tenant, revoked-key, hostile input, headers, and cookie security",
  {
    timeout: 240_000,
  },
  ({ browser, screen }) =>
    Effect.gen(function* () {
      const surface = { browser, screen };
      const { apiKey: securityApiKey = "" } = yield* createAccount(
        surface,
        "security"
      );
      const second = yield* createApiAccount("tenant-b");
      yield* Effect.gen(function* () {
        const { cardId: targetCard } = yield* Effect.promise(() =>
          clientFor(securityApiKey).cards.create({
            content: `security-tenant-a-${Date.now()}`,
            source: "e2e",
          })
        );
        expect(targetCard).toBeTruthy();
        expect(
          (yield* apiFetch(`/v1/cards/${targetCard}`, second.apiKey)).status
        ).toBe(404);
        const revokedKey = yield* generateApiKey(surface);
        yield* revokeVisibleKey(surface, revokedKey);
        expect((yield* apiFetch("/v1/tags", revokedKey)).status).toBe(401);
        const hostile = `<img src=x onerror="window.__teakXss=1"> javascript:alert(1) שלום ${"x".repeat(100_000)}`;
        yield* Effect.promise(() =>
          clientFor(securityApiKey).cards.create({
            content: hostile,
            source: "e2e",
            tags: ["xss"],
          })
        );
        yield* gotoApp(browser, "/");
        yield* Effect.promise(() =>
          expect(
            screen
              .getByRole("main")
              .getByText(/javascript:alert\(1\)/)
              .first()
          ).toBeVisible()
        );
        expect(
          yield* Effect.promise(() =>
            browser.evaluate(() => typeof (window as any).__teakXss)
          )
        ).toBe("undefined");
        // The local stack serves http, so the session cookie can't be Secure
        // here; AuthKit sets Secure from an https redirect URI.
        const session = (yield* Effect.promise(() => browser.cookies())).find(
          (cookie) => cookie.name === "wos-session"
        );
        expect(session).toMatchObject({ httpOnly: true, sameSite: "Lax" });
        // Headers come from plain requests that share the page's cookies:
        // navigating away while the page is still refreshing its session would
        // race the rotated refresh token. A same-origin fetch from the page keeps
        // any rotated cookie in the browser.
        const responses = yield* Effect.promise(() =>
          browser.evaluate(
            async (paths) =>
              await Promise.all(
                paths.map(async (path) => {
                  const response = await fetch(path, {
                    credentials: "same-origin",
                  });
                  return {
                    csp: response.headers.get("content-security-policy"),
                    hsts: response.headers.get("strict-transport-security"),
                    path,
                  };
                })
              ),
            [appHref("/sign-in"), appHref("/settings")]
          )
        );
        expect(responses).toHaveLength(2);
        for (const response of responses) {
          expect(response.hsts, response.path).toBeTruthy();
          const csp = response.csp ?? "";
          expect(csp, response.path).toBeTruthy();
          const imgSrc = csp
            .split(";")
            .map((directive) => directive.trim())
            .find((directive) => directive.startsWith("img-src"));
          expect(imgSrc, response.path).toBeTruthy();
          expect(imgSrc, response.path).toContain("r2.cloudflarestorage.com");
        }
      }).pipe(
        Effect.ensuring(
          Effect.gen(function* () {
            yield* revokeVisibleKey(surface, securityApiKey);
          })
        )
      );
    })
);
