import { web } from "@e2e-dev/web";
import { suiteConfig } from "./src/config/suite.ts";
import { stackAppUrl } from "./src/helpers/env.ts";

// The matrix journey in Safari's engine, at desktop size and at an iPhone's
// (390x844), where the sidebar folds away.
export default suiteConfig("webkit", {
  targets: [
    {
      name: "webkit",
      engine: web({ browser: "webkit" }),
      app: { url: stackAppUrl() },
    },
    {
      name: "webkit-phone",
      engine: web({
        browser: "webkit",
        viewport: { width: 390, height: 844 },
      }),
      app: { url: stackAppUrl() },
    },
  ],
  tests: ["src/matrix/**/*.e2e.ts"],
  retries: 0,
  workers: 1,
});
