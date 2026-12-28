import { web } from "@e2e-dev/web";
import { published } from "./src/helpers/env.ts";

// One journey on the live app, with the account in TEAK_SMOKE_EMAIL and
// TEAK_SMOKE_PASSWORD. The logs are public and a trace shows what is typed,
// so this keeps neither, and its workflow uploads nothing.
export default {
  targets: [
    {
      name: "production",
      engine: web(),
      app: { url: process.env.TEAK_SMOKE_URL || published.appUrl },
    },
  ],
  tests: ["src/production/**/*.e2e.ts"],
  cache: "off",
  assertionTimeout: 20_000,
  timeout: 180_000,
  // A deploy may still be reaching every Cloudflare location.
  retries: 1,
  workers: 1,
  trace: "off",
  video: "off",
  output: ".e2e/production",
  reporters: ["list"],
} satisfies import("e2e").E2EConfig;
