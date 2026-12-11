#!/usr/bin/env bun
// The commit hook's Turbo checks. It typechecks and lints only the workspaces
// that hold a staged file, not the ones that depend on them: a packages/shared
// change typechecks shared alone, and ray lint runs only for apps/raycast.
// CI runs every workspace's checks on every push, so a break in a dependent
// shows there. The repo tests (scripts/repo) always run, because they check
// rules that span the whole repo, such as generated copies.
import { join } from "node:path";
import { Console, Effect } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { runCommand } from "../dev/proc.ts";
import { runScript, ScriptFailure } from "../lib/runtime.ts";
import { GitFailed } from "./check-lockfile.ts";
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

const stagedPaths = Effect.gen(function* () {
  const result = yield* runCommand(
    ["git", "diff", "--cached", "--name-only", "--no-renames", "-z"],
    { cwd: ROOT, timeoutMs: 60_000 }
  );
  if (result.exitCode !== 0) {
    return yield* new GitFailed({
      message: `git diff --cached failed: ${result.stderr}`,
    });
  }
  return result.stdout.split("\0").filter(Boolean);
});

/** Runs Turbo through turbo-affected.sh, its output on this terminal. */
const turbo = Effect.fnUntraced(function* (args: string[]) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const exitCode = yield* spawner.exitCode(
    ChildProcess.make(
      "sh",
      [join(ROOT, "scripts/repo/turbo-affected.sh"), ...args],
      {
        cwd: ROOT,
        stdin: "inherit",
        stdout: "inherit",
        stderr: "inherit",
      }
    )
  );
  if (exitCode !== 0) {
    // Turbo already said what failed.
    return yield* new ScriptFailure({ code: exitCode, message: "" });
  }
});

const main = Effect.fn("preCommitChecks")(function* () {
  const workspaces = stagedWorkspaces(
    yield* stagedPaths,
    workspaceDirectories(ROOT)
  );
  if (workspaces.length > 0) {
    yield* Console.log(`Checking staged workspaces: ${workspaces.join(", ")}`);
    yield* turbo([
      "run",
      "typecheck",
      "lint",
      ...workspaces.map((dir) => `--filter=./${dir}`),
    ]);
  }
  const tasks = workspaces.includes("scripts")
    ? ["test", "test:repo"]
    : ["test:repo"];
  yield* turbo(["run", ...tasks, "--filter=@teak/scripts"]);
});

if (import.meta.main) {
  runScript(main());
}
