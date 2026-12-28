import { describe, expect } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
import { ConfigProvider, Effect } from "effect";
import { workosWebConfig } from "@/lib/workos-config";

const clientId = "client_web123";
const environment = {
  WORKOS_CLIENT_ID: clientId,
  WORKOS_COOKIE_PASSWORD: "test-session-password-for-fixtures-only",
  VITE_PUBLIC_WORKOS_REDIRECT_URI: "http://localhost:3142/app/callback",
  NODE_ENV: "development",
};

const configured = (overrides: Partial<typeof environment> = {}) =>
  workosWebConfig.pipe(
    Effect.provideService(
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromEnv({
        env: Object.fromEntries(
          Object.entries({ ...environment, ...overrides }).filter(
            ([, value]) => value !== undefined
          )
        ) as Record<string, string>,
      })
    )
  );

describe("AuthKit web configuration", () => {
  it.effect("keeps local callback transport and registered client bound", () =>
    Effect.gen(function* () {
      expect(yield* configured()).toEqual({
        clientId,
        origin: "http://localhost:3142",
        redirectUri: environment.VITE_PUBLIC_WORKOS_REDIRECT_URI,
      });
      const deployed = yield* configured({
        NODE_ENV: "production",
        VITE_PUBLIC_WORKOS_REDIRECT_URI: "https://teakvault.com/app/callback",
      });
      expect(deployed.origin).toBe("https://teakvault.com");
    })
  );

  it.effect.each([
    { WORKOS_CLIENT_ID: undefined },
    { WORKOS_COOKIE_PASSWORD: undefined },
    { VITE_PUBLIC_WORKOS_REDIRECT_URI: undefined },
    { WORKOS_CLIENT_ID: "client_bad/path" },
    { WORKOS_COOKIE_PASSWORD: "short" },
  ])("denies a missing or malformed setting (%#)", (overrides) =>
    Effect.gen(function* () {
      expect(yield* Effect.flip(configured(overrides))).toMatchObject({
        _tag: "SignInNotConfigured",
        message: "Sign-in is not configured for this environment.",
      });
    })
  );

  it.effect.each([
    "not-a-url",
    "http://evil.example/app/callback",
    "https://teakvault.com/app/other",
    "https://teakvault.com/callback",
    "https://evil.example/app/callback?next=/",
    "https://name:password@teakvault.com/app/callback",
    "https://teakvault.com/app/callback#token",
  ])("denies an unsafe callback (%#)", (url) =>
    Effect.gen(function* () {
      const refused = yield* Effect.flip(
        configured({ VITE_PUBLIC_WORKOS_REDIRECT_URI: url })
      );
      expect(refused).toMatchObject({
        _tag: "InvalidSignInCallback",
        message: "Invalid sign-in callback configuration.",
      });
    })
  );
});
