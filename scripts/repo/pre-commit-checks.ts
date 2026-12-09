#!/usr/bin/env bun
// The commit hook's Turbo checks. It typechecks and lints only the workspaces
// that hold a staged file, not the ones that depend on them: a packages/shared
// change typechecks shared alone, and ray lint runs only for apps/raycast.
// CI runs every workspace's checks on every push, so a break in a dependent
// shows there. The repo tests (scripts/repo) always run, because they check
// rules that span the whole repo, such as generated copies.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { workspaceDirectories } from "./workspaces.ts";

const ROOT = join(import.meta.dir, "../..");

// The scripts workspace typechecks and tests the native apps' TypeScript,
// which is in no workspace of its own.
const SCRIPTS_OWNED = /^apps\/(?:apple|android)\/(?:scripts|tests)\//;

/** The workspace directories that hold at least one of these paths. */
export const stagedWorkspaces = (
  paths: string[],
  workspaces: string[]
): string[] => {
  const byLength = [...workspaces].sort((a, b) => b.length - a.length);
  const found = new Set<string>();
  for (const path of paths) {
    if (SCRIPTS_OWNED.test(path) && workspaces.includes("scripts")) {
      found.add("scripts");
      continue;
    }
    const workspace = byLength.find((dir) => path.startsWith(`${dir}/`));
    if (workspace) {
      found.add(workspace);
    }
  }
  return [...found].sort();
};

const stagedPaths = (): string[] => {
  const result = spawnSync(
    "git",
    ["diff", "--cached", "--name-only", "--no-renames", "-z"],
    { cwd: ROOT, encoding: "utf-8" }
  );
  if (result.status !== 0) {
    throw new Error(`git diff --cached failed: ${result.stderr}`);
  }
  return result.stdout.split("\0").filter(Boolean);
};

const turbo = (args: string[]) => {
  const result = spawnSync(
    "sh",
    [join(ROOT, "scripts/repo/turbo-affected.sh"), ...args],
    { cwd: ROOT, stdio: "inherit" }
  );
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
};

if (import.meta.main) {
  const workspaces = stagedWorkspaces(
    stagedPaths(),
    workspaceDirectories(ROOT)
  );
  if (workspaces.length > 0) {
    console.log(`Checking staged workspaces: ${workspaces.join(", ")}`);
    turbo([
      "run",
      "typecheck",
      "lint",
      ...workspaces.map((dir) => `--filter=./${dir}`),
    ]);
  }
  const tasks = workspaces.includes("scripts")
    ? ["test", "test:repo"]
    : ["test:repo"];
  turbo(["run", ...tasks, "--filter=@teak/scripts"]);
}
