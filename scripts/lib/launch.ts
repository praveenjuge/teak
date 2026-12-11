#!/usr/bin/env bun
/**
 * Starts a repo script that may run before `bun install`:
 *
 *   bun --no-env-file scripts/lib/launch.ts [--no-install] <script> [args...]
 *
 * Scripts are Effect programs, so they can't load until node_modules holds
 * Effect. When it doesn't, this installs the workspace's packages with
 * `bun ci` (or, with `--no-install`, says to run setup and exits 1), then
 * replaces itself with `bun --no-env-file <script> [args...]`. `<script>` is
 * relative to scripts/. `bun run setup`, `bun run dev`, `bun run doctor` and
 * the agent-skills install go through it.
 *
 * It imports no installed packages; keep it that way.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "../..");

/** Whether node_modules holds what every script needs to load. */
export const packagesInstalled = (root: string = ROOT): boolean =>
  existsSync(join(root, "node_modules/effect/package.json")) &&
  existsSync(join(root, "node_modules/@effect/platform-bun/package.json"));

export interface LaunchArgs {
  install: boolean;
  rest: string[];
  script: string;
}

export const parseLaunchArgs = (argv: string[]): LaunchArgs | null => {
  const install = argv[0] !== "--no-install";
  const [script, ...rest] = install ? argv : argv.slice(1);
  return script ? { install, rest, script } : null;
};

const main = (argv: string[]): number => {
  const args = parseLaunchArgs(argv);
  if (!args) {
    console.error(
      "Usage: bun scripts/lib/launch.ts [--no-install] <script> [args...]"
    );
    return 1;
  }
  if (!packagesInstalled()) {
    if (!args.install) {
      console.error(
        "node_modules is missing; run `bun run setup` (it installs the pinned packages) and re-run."
      );
      return 1;
    }
    // stderr, so a script's own stdout (such as --json) stays clean.
    console.error("Installing packages…");
    const install = spawnSync("bun", ["ci"], {
      cwd: ROOT,
      stdio: ["ignore", process.stderr, process.stderr],
    });
    if (install.status !== 0) {
      return install.status ?? 1;
    }
  }
  const command = [
    process.execPath,
    "--no-env-file",
    join(ROOT, "scripts", args.script),
    ...args.rest,
  ];
  if (!process.execve) {
    const child = spawnSync(command[0] ?? "bun", command.slice(1), {
      stdio: "inherit",
    });
    return child.status ?? 1;
  }
  return process.execve(process.execPath, command);
};

if (import.meta.main) {
  process.exitCode = main(process.argv.slice(2));
}
