import type { E2EConfig } from "e2e";

export const suiteConfig = (
  suite: string,
  overrides: Omit<E2EConfig, "reporters" | "output" | "cache"> &
    Partial<Pick<E2EConfig, "cache">>
): E2EConfig => ({
  cache: "off",
  assertionTimeout: 15_000,
  timeout: 120_000,
  trace: "retain-on-failure",
  // Recording every test took a third of the run's time. A failed one has its
  // trace, and a retry records.
  video: "on-first-retry",
  output: `.e2e/${suite}`,
  reporters: ["list", "junit", "markdown"],
  ...overrides,
});
