import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { it, runTest } from "@teak/shared/testing/effectTest";
import { Effect, Option } from "effect";
import { FetchHttpClient } from "effect/http";
import { workosEntryRedirect } from "@/lib/auth-entry";

const originalFetch = globalThis.fetch;
const keys = [
  "WORKOS_CLIENT_ID",
  "WORKOS_API_KEY",
  "WORKOS_COOKIE_PASSWORD",
  "VITE_PUBLIC_WORKOS_REDIRECT_URI",
  "NODE_ENV",
];
const originalEnvironment = Object.fromEntries(
  keys.map((key) => [key, process.env[key]])
);
process.env.WORKOS_CLIENT_ID = "client_web123";
Reflect.deleteProperty(process.env, "WORKOS_API_KEY");
process.env.WORKOS_COOKIE_PASSWORD = "test-session-password-for-fixtures-only";
process.env.VITE_PUBLIC_WORKOS_REDIRECT_URI =
  "http://localhost:3142/app/callback";
Object.assign(process.env, { NODE_ENV: "development" });
const { sessionHintHeaders, signInGuard } = await import("../server/session");
const { analyticsProxy } = await import("../server/analyticsProxy");
const { createNonce, withSecurityHeaders } =
  await import("../server/securityHeaders");

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("the sign-in origin", () => {
  test.each([
    "https://evil.example/settings",
    "https://evil.example/callback?code=old",
    "http://localhost:9999/sign-in",
  ])("denies %s, outside the configured deployment", (url) => {
    const response = Effect.runSync(signInGuard(new Request(url)));
    expect(response?.status).toBe(400);
    expect(response?.headers.get("location")).toBeNull();
  });

  test.each([
    "/app/",
    "/app/settings?tab=account",
    "/app/callback?code=a&state=b",
  ])("lets the app's own origin reach %s", (path) => {
    expect(
      Effect.runSync(signInGuard(new Request(`http://localhost:3142${path}`)))
    ).toBe(null);
  });

  test.each(["/app/share"])("lets %s answer from any origin", (path) => {
    expect(
      Effect.runSync(signInGuard(new Request(`https://teak.test${path}`)))
    ).toBe(null);
  });
});

describe("the session hint teakvault.com reads", () => {
  const hint = (origin: string, cookie: string | null, signedIn: boolean) =>
    sessionHintHeaders(
      cookie?.match(/(?:^|; )teak_session_hint=([^;]*)/)?.[1],
      origin,
      signedIn
    );

  test("tells teakvault.com the browser is signed in, over HTTPS only", () => {
    expect(hint("https://app.teakvault.com", "wos-session=x", true)).toEqual([
      "teak_session_hint=1; Path=/; Max-Age=2592000; Domain=teakvault.com; SameSite=Lax; Secure",
    ]);
  });

  test("clears a signed-in hint the session no longer backs, on its domain", () => {
    expect(
      hint("https://app.teakvault.com", "a=b; teak_session_hint=1", false)
    ).toEqual([
      "teak_session_hint=; Path=/; Max-Age=0; SameSite=Lax; Secure",
      "teak_session_hint=; Path=/; Max-Age=0; Domain=teakvault.com; SameSite=Lax; Secure",
    ]);
  });

  test("leaves a hint that already matches the session alone", () => {
    expect(
      hint("https://app.teakvault.com", "teak_session_hint=1", true)
    ).toEqual([]);
    expect(hint("https://app.teakvault.com", null, false)).toEqual([]);
  });
});

describe("signed-in visits to sign-in", () => {
  test("send a signed-in visit with a foreign next home, not off the site", () => {
    const redirect = workosEntryRedirect(
      new URL(
        "http://localhost:3142/app/sign-in?next=https%3A%2F%2Fevil.example%2F"
      ),
      true
    );
    expect(redirect?.toString()).toBe("http://localhost:3142/app/");
  });

  test.each([
    ["a renewal", "/sign-in?renew=1&next=%2Fsettings", true],
    ["a sign-in after a failed callback", "/sign-in?reauth=1", true],
    ["a signed-out visit", "/sign-in?next=%2Fsettings", false],
    ["any other page", "/settings", true],
  ])("leave %s to AuthKit or the app", (_name, path, signedIn) => {
    expect(
      workosEntryRedirect(new URL(`http://localhost:3142${path}`), signedIn)
    ).toBeNull();
  });
});

describe("the /ingest analytics proxy", () => {
  const forwarded: Request[] = [];
  const inits: RequestInit[] = [];
  let answer = () => new Response("ok");
  const posthog = ((input: RequestInfo | URL, init?: RequestInit) => {
    forwarded.push(new Request(input, init));
    inits.push(init ?? {});
    return Promise.resolve(answer());
  }) as typeof fetch;
  const proxy = (path: string, init?: RequestInit) => {
    forwarded.length = 0;
    inits.length = 0;
    return analyticsProxy(
      new Request(`http://localhost:3142${path}`, init)
    ).pipe(
      Effect.map(Option.getOrNull),
      Effect.provide(FetchHttpClient.layer),
      Effect.provideService(FetchHttpClient.Fetch, posthog)
    );
  };

  test.each([
    ["/app/ingest/e/?ip=0", "https://us.i.posthog.com/e/?ip=0"],
    [
      "/app/ingest/static/recorder.js?v=1",
      "https://us-assets.i.posthog.com/static/recorder.js?v=1",
    ],
    [
      "/app/ingest/array/phc_x/config",
      "https://us-assets.i.posthog.com/array/phc_x/config",
    ],
  ])("forwards %s to PostHog without the session cookie", (path, target) =>
    runTest(
      Effect.scoped(
        Effect.gen(function* () {
          const response = yield* proxy(path, {
            headers: { cookie: "wos-session=secret", "user-agent": "test" },
          });
          expect(yield* Effect.promise(async () => response?.text())).toBe(
            "ok"
          );
          expect(forwarded.map((request) => request.url)).toEqual([target]);
          expect(forwarded[0]?.headers.get("cookie")).toBeNull();
          expect(forwarded[0]?.headers.get("user-agent")).toBe("test");
        })
      )
    )
  );

  it.live("forwards an event's body", () =>
    Effect.gen(function* () {
      yield* proxy("/app/ingest/e/", { method: "POST", body: '{"event":"x"}' });
      expect(forwarded[0]?.method).toBe("POST");
      expect(yield* Effect.promise(() => forwarded[0]?.text())).toBe(
        '{"event":"x"}'
      );
    })
  );

  it.live("hands PostHog's redirects back instead of following them", () =>
    Effect.gen(function* () {
      answer = () => Response.redirect("https://us.posthog.com/x", 302);
      yield* Effect.gen(function* () {
        const response = yield* proxy("/app/ingest/decide/");
        expect(response?.status).toBe(302);
        expect(response?.headers.get("location")).toBe(
          "https://us.posthog.com/x"
        );
        expect(inits[0]?.redirect).toBe("manual");
        expect(forwarded[0]?.headers.get("traceparent")).toBeNull();
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            answer = () => new Response("ok");
          })
        )
      );
    })
  );

  test.each([
    "/app/ingest//evil.example/steal",
    "/app/ingest//16909060/x",
    "/app/ingest/%5Cevil.example/x",
  ])("keeps %s on PostHog's host", (path) =>
    runTest(
      Effect.scoped(
        Effect.gen(function* () {
          yield* proxy(path);
          expect(
            forwarded.map((request) => new URL(request.url).origin)
          ).toEqual(["https://us.i.posthog.com"]);
        })
      )
    )
  );

  test.each([
    "/app/",
    "/app/settings",
    "/app/ingestion",
    "/app/ingest",
    "/ingest/e/",
  ])("leaves %s to the app", (path) =>
    runTest(
      Effect.scoped(
        Effect.gen(function* () {
          expect(yield* proxy(path)).toBeNull();
          expect(forwarded).toEqual([]);
        })
      )
    )
  );
});

describe("response headers", () => {
  test("every page carries the CSP and is never cached", () => {
    const page = withSecurityHeaders(
      new Response("<html></html>", {
        headers: {
          "Cache-Control": "public, max-age=60",
          "Content-Type": "text/html; charset=utf-8",
        },
      })
    );
    expect(page.headers.get("content-security-policy")).toContain(
      "frame-ancestors 'none'"
    );
    expect(page.headers.get("x-frame-options")).toBe("DENY");
    expect(page.headers.get("cache-control")).toBe("private, no-store");
  });

  test("a page's CSP runs inline scripts only with its own nonce", () => {
    const nonce = createNonce();
    expect(nonce).not.toBe(createNonce());
    const page = withSecurityHeaders(
      new Response("<html></html>", {
        headers: { "Content-Type": "text/html; charset=utf-8" },
      }),
      nonce
    );
    const scriptSrc = page.headers
      .get("content-security-policy")
      ?.split("; ")
      .find((directive) => directive.startsWith("script-src "));
    expect(scriptSrc).toContain(`'nonce-${nonce}'`);
    expect(scriptSrc).not.toContain("'unsafe-inline'");
  });

  test("other responses keep their own caching and headers", () => {
    const manifest = withSecurityHeaders(
      new Response("{}", {
        headers: {
          "Cache-Control": "public, max-age=0, must-revalidate",
          "Content-Type": "application/manifest+json",
          "Referrer-Policy": "no-referrer",
        },
      })
    );
    expect(manifest.headers.get("content-security-policy")).toContain(
      "default-src 'self'"
    );
    expect(manifest.headers.get("cache-control")).toBe(
      "public, max-age=0, must-revalidate"
    );
    expect(manifest.headers.get("referrer-policy")).toBe("no-referrer");
  });

  test("a server function's answer without its own caching is never cached", () => {
    const answer = withSecurityHeaders(
      new Response('{"accessToken":"token"}', {
        headers: { "Content-Type": "application/json" },
      })
    );
    expect(answer.headers.get("cache-control")).toBe("private, no-store");
  });

  test("a redirect's immutable headers still get them", () => {
    const redirect = withSecurityHeaders(
      Response.redirect("http://localhost:3142/sign-in", 303)
    );
    expect(redirect.status).toBe(303);
    expect(redirect.headers.get("location")).toBe(
      "http://localhost:3142/sign-in"
    );
    expect(redirect.headers.get("content-security-policy")).toBeTruthy();
  });
});

afterAll(() => {
  for (const key of keys) {
    const value = originalEnvironment[key];
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
});
