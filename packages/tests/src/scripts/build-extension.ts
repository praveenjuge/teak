#!/usr/bin/env bun
// `bun run e2e:extension-build`: builds the browser extension for the running
// E2E stack, for running `e2e.extension.config.ts` on its own.
import { buildExtension } from "../config/extension";
import { env } from "../helpers/env";

await buildExtension(env.apiUrl);
console.log(`Built the extension for ${env.apiUrl}`);
