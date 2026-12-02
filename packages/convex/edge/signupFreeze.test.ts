import { afterEach, expect, test, vi } from "vitest";
import { setSignupsPaused } from "../__tests__/helpers/signups.test-utils";
import { api } from "../_generated/api";
import { newBackend } from "./helpers.testUtils";

afterEach(() => {
  vi.unstubAllEnvs();
});

test("public auth mode reports WorkOS and the sign-up flag without exposing credentials", async () => {
  vi.stubEnv("WORKOS_CLIENT_ID", "client_TEST");
  vi.stubEnv("WORKOS_API_KEY", "must-not-reach-clients");
  vi.stubEnv("MINIMUM_APPLE_APP_VERSION", "");
  vi.stubEnv("MINIMUM_ANDROID_APP_VERSION", "");
  const t = newBackend();
  setSignupsPaused(true);
  expect(await t.query(api.auth.getAuthMode, {})).toEqual({
    primary: "workos",
    signupsDisabled: true,
    accountChangesPaused: false,
    authKitClientId: "client_TEST",
    minimumAppVersions: { android: "1.0.0", apple: "1.0.0" },
  });
  setSignupsPaused(false);
  expect(await t.query(api.auth.getAuthMode, {})).toEqual({
    primary: "workos",
    signupsDisabled: false,
    accountChangesPaused: false,
    authKitClientId: "client_TEST",
    minimumAppVersions: { android: "1.0.0", apple: "1.0.0" },
  });
});

test("public auth mode reports the oldest app versions that may sync", async () => {
  const t = newBackend();
  vi.stubEnv("MINIMUM_APPLE_APP_VERSION", " 1.0.98 ");
  vi.stubEnv("MINIMUM_ANDROID_APP_VERSION", "not-a-version");
  const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const mode = await t.query(api.auth.getAuthMode, {});
  expect(mode.minimumAppVersions).toEqual({
    android: "1.0.0",
    apple: "1.0.98",
  });
  expect(errors).toHaveBeenCalledWith(
    expect.stringContaining("MINIMUM_ANDROID_APP_VERSION")
  );
  errors.mockRestore();
});
