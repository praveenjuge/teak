import { availableParallelism } from "node:os";
import { web } from "@e2e-dev/web";
import {
  cloudChromiumConnect,
  cloudChromiumPath,
} from "./src/config/cloud-chromium.ts";
import { suiteConfig } from "./src/config/suite.ts";
import { stackAppUrl, stackMode } from "./src/helpers/env.ts";

const cloudChromium = stackMode() === "dev" ? cloudChromiumPath() : undefined;
const engine = cloudChromium
  ? web({ connect: cloudChromiumConnect(cloudChromium) })
  : web();

export default suiteConfig("chromium", {
  targets: [{ name: "chromium", engine, app: { url: stackAppUrl() } }],
  tests: [
    "src/journey/**/*.e2e.ts",
    "src/web/**/*.e2e.ts",
    "src/matrix/**/*.e2e.ts",
  ],
  retries: 0,
  // The stack serves a prebuilt web app, so browsers no longer queue behind
  // Vite. Two cores stay with the backend and the server: GitHub's 4-core
  // runner gets 2 workers, a 10-core laptop 6. --workers overrides it.
  workers: Math.min(6, Math.max(1, availableParallelism() - 2)),
});
