import { web } from "@e2e-dev/web";
import { suiteConfig } from "./src/config/suite.ts";
import { FIXTURE_URLS } from "./src/helpers/env.ts";

process.env.TEAK_E2E_HERMETIC = "1";

// The note editor's test list in every browser engine: each has its own
// ways of typing, composing and deleting.
export default suiteConfig("editor", {
  targets: (["chromium", "webkit", "firefox"] as const).map((browser) => ({
    app: { url: FIXTURE_URLS.appOrigin },
    engine: web({ browser }),
    name: browser,
  })),
  tests: ["src/editor/**/*.e2e.ts"],
  timeout: 60_000,
  retries: 0,
});
