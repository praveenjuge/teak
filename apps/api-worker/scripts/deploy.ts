#!/usr/bin/env bun
// `bun run deploy [-- <wrangler deploy args>]`: applies teak-global's D1
// migrations, then deploys teak-api only when none is left pending. Declining
// Wrangler's prompt leaves them pending, and a Worker deployed then would
// answer healthz with 503. `--dry-run` touches no database.
import { join } from "node:path";

const WORKER_DIR = join(import.meta.dir, "..");
const DATABASE = "teak-global";

/** What `wrangler d1 migrations list` says about the remote database. */
export type MigrationState = "clean" | "pending" | "unknown";

export const migrationState = (
  exitCode: number,
  listing: string
): MigrationState => {
  if (exitCode !== 0) {
    return "unknown";
  }
  return listing.includes("No migrations to apply") ? "clean" : "pending";
};

/** Why a deploy stops, or null when it may go ahead. */
export const blockedDeploy = (state: MigrationState): string | null => {
  switch (state) {
    case "clean":
      return null;
    case "pending":
      return `${DATABASE} still has migrations to apply, so teak-api wasn't deployed.`;
    default:
      return `Couldn't list ${DATABASE}'s migrations (see Wrangler's error above), so teak-api wasn't deployed.`;
  }
};

const run = async (args: string[]) => {
  const code = await Bun.spawn(["bunx", "wrangler", ...args], {
    cwd: WORKER_DIR,
    stdio: ["inherit", "inherit", "inherit"],
  }).exited;
  if (code !== 0) {
    process.exit(code);
  }
};

if (import.meta.main) {
  const deployArgs = process.argv.slice(2);
  if (!deployArgs.includes("--dry-run")) {
    await run(["d1", "migrations", "apply", DATABASE, "--remote"]);
    const list = Bun.spawn(
      ["bunx", "wrangler", "d1", "migrations", "list", DATABASE, "--remote"],
      { cwd: WORKER_DIR, stdout: "pipe", stderr: "inherit" }
    );
    const listing = await new Response(list.stdout).text();
    const blocked = blockedDeploy(migrationState(await list.exited, listing));
    if (blocked) {
      console.error(`✗ ${blocked}\n${listing}`);
      process.exit(1);
    }
  }
  await run(["deploy", ...deployArgs]);
}
