import { web } from "@e2e-dev/web";
import { extensionConnect } from "./src/config/extension.ts";
import { suiteConfig } from "./src/config/suite.ts";
import { env, stackAppUrl } from "./src/helpers/env.ts";

export default suiteConfig("extension", {
  targets: [
    {
      name: "extension",
      engine: web({ connect: extensionConnect(env.apiUrl) }),
      app: { url: stackAppUrl() },
    },
  ],
  tests: ["src/extension-live/**/*.e2e.ts"],
  retries: 0,
  workers: 2,
});
