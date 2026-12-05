#!/usr/bin/env bun
import { join } from "node:path";
import { currentStack } from "../lib/stack-state.ts";
import { buildDevCommand, type DevArgs, parseDevArgs } from "./dev.ts";
import { resolveWorktree } from "./worktree-env.ts";

// The surfaces `bun run dev <target>` and `--all` run, under turbo, against
// the local stack scripts/dev/dev.ts made sure is running: each finds
// teak-api through the override it already reads.

const ROOT = join(import.meta.dir, "../..");

const surfaceEnv = async (): Promise<Record<string, string>> => {
  const ports = await resolveWorktree(ROOT);
  const { state } = currentStack(ROOT);
  const api = state?.ready ? state.urls.apiOrigin : undefined;
  return {
    PORT: String(ports.web),
    DOCS_PORT: String(ports.docs),
    EXTENSION_PORT: String(ports.extension),
    ...(api
      ? {
          // The docs site and Raycast.
          TEAK_DEV_API_URL: api,
          // The CLI.
          TEAK_API_URL: api,
          // The extension, which still checks for a site URL.
          VITE_PUBLIC_API_URL: api,
          VITE_PUBLIC_CONVEX_SITE_URL: api,
        }
      : {}),
  };
};

const runSurfaces = async (args: DevArgs): Promise<number> => {
  if (args.headless) {
    console.log("dev --headless: streaming output, no interactive input.");
  }
  const result = Bun.spawnSync(
    buildDevCommand(args.target, { all: args.all, headless: args.headless }),
    {
      cwd: ROOT,
      stdout: "inherit",
      stderr: "inherit",
      stdin: args.headless ? "ignore" : "inherit",
      env: {
        ...process.env,
        ...(await surfaceEnv()),
        ...(args.headless ? { TURBO_UI: "false" } : {}),
      },
    }
  );
  return result.exitCode ?? 1;
};

if (import.meta.main) {
  process.exitCode = await runSurfaces(parseDevArgs(process.argv.slice(2)));
}
