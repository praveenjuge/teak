#!/usr/bin/env bun
// `bun run deploy`: applies teak-global's D1 migrations, then deploys teak-api
// only when none is left pending. Declining Wrangler's prompt leaves them
// pending, and a Worker deployed then would answer healthz with 503.
import { join } from "node:path";

const WORKER_DIR = join(import.meta.dir, "..");
const DATABASE = "teak-global";

const wrangler = (args: string[], stdout: "inherit" | "pipe" = "inherit") =>
  Bun.spawn(["bunx", "wrangler", ...args], {
    cwd: WORKER_DIR,
    stdin: "inherit",
    stdout,
    stderr: "inherit",
  });

const run = async (args: string[]) => {
  const code = await wrangler(args).exited;
  if (code !== 0) {
    process.exit(code);
  }
};

await run(["d1", "migrations", "apply", DATABASE, "--remote"]);

const list = wrangler(
  ["d1", "migrations", "list", DATABASE, "--remote"],
  "pipe"
);
const pending = await new Response(list.stdout).text();
if ((await list.exited) !== 0 || !pending.includes("No migrations to apply")) {
  console.error(
    `✗ ${DATABASE} still has migrations to apply, so teak-api wasn't deployed.\n${pending}`
  );
  process.exit(1);
}

await run(["deploy"]);
