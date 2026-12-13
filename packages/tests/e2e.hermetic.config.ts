import { web } from "@e2e-dev/web";
import { suiteConfig } from "./src/config/suite.ts";
import { FIXTURE_URLS } from "./src/helpers/env.ts";

process.env.TEAK_E2E_HERMETIC = "1";

export default suiteConfig("hermetic", {
  targets: [
    {
      name: "chromium",
      engine: web(),
      app: { url: FIXTURE_URLS.appOrigin },
    },
  ],
  tests: ["src/auth-runtime/**/*.e2e.ts", "src/extension/**/*.e2e.ts"],
  timeout: 30_000,
  retries: 0,
  // The consent specs replace their worker's global fetch while they run.
  // Each worker has its own globals, and a file's tests run in order on one
  // worker, so two workers never see each other's fetch.
  workers: 2,
  trace: "on",
});
