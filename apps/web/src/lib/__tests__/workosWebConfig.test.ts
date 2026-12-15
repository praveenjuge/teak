import { describe, expect, test } from "bun:test";
import { readWorkosWebConfig } from "@/lib/workos-config";

const clientId = "client_web123";
const environment = {
  WORKOS_CLIENT_ID: clientId,
  WORKOS_COOKIE_PASSWORD: "test-session-password-for-fixtures-only",
  VITE_PUBLIC_WORKOS_REDIRECT_URI: "http://localhost:3142/app/callback",
  NODE_ENV: "development",
};

describe("AuthKit web configuration", () => {
  test("reports malformed callback configuration consistently", () => {
    expect(() =>
      readWorkosWebConfig({
        ...environment,
        VITE_PUBLIC_WORKOS_REDIRECT_URI: "not-a-url",
      })
    ).toThrow("Invalid sign-in callback configuration.");
  });
  test("keeps local callback transport and registered client bound", () => {
    expect(readWorkosWebConfig(environment)).toEqual({
      clientId,
      origin: "http://localhost:3142",
      redirectUri: environment.VITE_PUBLIC_WORKOS_REDIRECT_URI,
    });
    expect(
      readWorkosWebConfig({
        ...environment,
        NODE_ENV: "production",
        VITE_PUBLIC_WORKOS_REDIRECT_URI: "https://teakvault.com/app/callback",
      }).origin
    ).toBe("https://teakvault.com");
  });
  test.each([
    "WORKOS_CLIENT_ID",
    "WORKOS_COOKIE_PASSWORD",
    "VITE_PUBLIC_WORKOS_REDIRECT_URI",
  ])("denies absent %s", (key) => {
    expect(() =>
      readWorkosWebConfig({ ...environment, [key]: undefined })
    ).toThrow("Sign-in is not configured for this environment.");
  });
  test.each([
    "http://evil.example/app/callback",
    "https://teakvault.com/app/other",
    "https://teakvault.com/callback",
    "https://evil.example/app/callback?next=/",
    "https://name:password@teakvault.com/app/callback",
    "https://teakvault.com/app/callback#token",
  ])("denies unsafe callback %s", (url) => {
    expect(() =>
      readWorkosWebConfig({
        ...environment,
        VITE_PUBLIC_WORKOS_REDIRECT_URI: url,
      })
    ).toThrow("Invalid sign-in callback configuration.");
  });
  test.each([
    ["a malformed client ID", { WORKOS_CLIENT_ID: "client_bad/path" }],
    ["a weak cookie password", { WORKOS_COOKIE_PASSWORD: "short" }],
  ])("denies %s", (_name, override) => {
    expect(() =>
      readWorkosWebConfig({ ...environment, ...override })
    ).toThrow();
  });
});
