import { web } from "@e2e-dev/web";
import { gateway } from "ai";
import { suiteConfig } from "./src/config/suite.ts";
import { stackAppUrl } from "./src/helpers/env.ts";

// `bun run e2e:explore`: an agent explores what changed and reports bugs,
// signed in to a seeded account (src/explore). The only suite with a model:
// it needs AI_GATEWAY_API_KEY, and the `E2E` workflow runs it nightly.
export default suiteConfig("explore", {
  targets: [{ name: "chromium", engine: web(), app: { url: stackAppUrl() } }],
  tests: ["src/explore/**/*.e2e.ts"],
  agents: {
    default: {
      model: gateway(
        process.env.E2E_EXPLORE_MODEL ?? "anthropic/claude-sonnet-5.5"
      ),
    },
  },
  retries: 0,
  workers: 1,
});
