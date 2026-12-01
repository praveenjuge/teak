import { vi } from "vitest";

/** Pauses or reopens sign-ups the way the deployment's env var does. */
export const setSignupsPaused = (paused: boolean) =>
  vi.stubEnv("SIGNUPS_PAUSED", paused ? "true" : "false");
