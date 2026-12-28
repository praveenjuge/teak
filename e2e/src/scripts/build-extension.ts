#!/usr/bin/env bun
// `bun run e2e:extension-build`: builds the browser extension for the running
// E2E stack, for running `e2e.extension.config.ts` on its own.
import { runScript } from "@teak/scripts/lib/runtime";
import { Console, Effect } from "effect";
import { buildExtension } from "../config/extension";
import { env } from "../helpers/env";

runScript(
  buildExtension(env.apiUrl).pipe(
    Effect.andThen(Console.log(`Built the extension for ${env.apiUrl}`))
  )
);
