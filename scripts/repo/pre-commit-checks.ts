#!/usr/bin/env bun
// The commit hook's checks. When a workspace holds a staged file, Bun's type
// checker reads every workspace (`bun run types`, a few seconds), so a break in
// a dependent shows here; Effect's diagnostics wait for CI's `typecheck`. Lint
// runs only for the workspaces with a staged file, and the docs' own
// typecheck, which also checks its pages, only for the docs. The repo tests (scripts/repo) always run, because they check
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

const run = Effect.fnUntraced(function* (file: string, args: string[]) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const exitCode = yield* spawner.exitCode(
    ChildProcess.make(file, args, {
      cwd: ROOT,
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    })
  );
  if (exitCode !== 0) {
    // The command already said what failed.
    return yield* new ScriptFailure({ code: exitCode, message: "" });
  }
});

const turbo = (args: string[]) =>
  run("sh", [join(ROOT, "scripts/repo/turbo-affected.sh"), ...args]);

const main = Effect.fn("preCommitChecks")(function* () {
  const workspaces = stagedWorkspaces(
    yield* stagedPaths,
    workspaceDirectories(ROOT)
  );
  if (workspaces.length > 0) {
    yield* Console.log(`Checking staged workspaces: ${workspaces.join(", ")}`);
    yield* run(process.execPath, ["run", "types"]);
    yield* turbo([
      "run",
      "lint",
      ...workspaces.map((dir) => `--filter=./${dir}`),
    ]);
    if (workspaces.includes("apps/docs")) {
      yield* turbo(["run", "typecheck", "--filter=./apps/docs"]);
    }
  }
  const tasks = workspaces.includes("scripts")
    ? ["test", "test:repo"]
    : ["test:repo"];
  yield* turbo(["run", ...tasks, "--filter=@teak/scripts"]);
});

if (import.meta.main) {
  runScript(main());
}
