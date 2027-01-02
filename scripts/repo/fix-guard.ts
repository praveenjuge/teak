#!/usr/bin/env bun
/**
 * A fix brings what would have caught it: a test, a lint rule, a type or a CI
 * check. When nothing can, the commit says why on a line of its own:
 *
 *   No guard: the store changed its answer, which no test here can see
 *
 *   bun scripts/repo/fix-guard.ts <commit message file>   the commit hook
 *   bun scripts/repo/fix-guard.ts <base>..HEAD            GitHub, on a push
 */
import { join } from "node:path";
import { Console, Effect, FileSystem } from "effect";
import { runCommand } from "../dev/proc.ts";
import { runScript, ScriptFailure } from "../lib/runtime.ts";

const ROOT = join(import.meta.dir, "../..");

/** Docs, versions and dependencies have checks of their own. */
const CODE = /\.(?:astro|css|java|js|jsx|kt|kts|sh|sql|swift|ts|tsx)$/;

const GUARD =
  /\.test\.|\/__tests__\/|(?:^|\/)tests?\/|\/androidTest\/|Tests\/|^e2e\/|^scripts\/(?:lint|repo)\/|(?:^|\/)tsconfig[^/]*\.json$|^bunfig\.toml$|^\.github\/workflows\//;

const FIX = /^fix(?:\([^)]*\))?!?:/;
const REASON = /^No guard: \S.{9,}$/m;

export const needsGuard = (
  message: string,
  paths: readonly string[]
): boolean =>
  FIX.test(message) &&
  !REASON.test(message) &&
  paths.some((path) => CODE.test(path)) &&
  !paths.some((path) => GUARD.test(path));

const git = Effect.fnUntraced(function* (...args: string[]) {
  const { exitCode, stderr, stdout } = yield* runCommand(["git", ...args], {
    cwd: ROOT,
    timeoutMs: 60_000,
  });
  if (exitCode !== 0) {
    return yield* new ScriptFailure({
      message: `git ${args[0]} failed: ${stderr}`,
    });
  }
  return stdout;
});

const paths = (text: string) => text.split("\n").filter(Boolean);

const inRange = Effect.fnUntraced(function* (range: string) {
  const found: string[] = [];
  for (const hash of paths(yield* git("rev-list", "--no-merges", range))) {
    const message = yield* git("show", "-s", "--format=%B", hash);
    const changed = yield* git("show", "--format=", "--name-only", hash);
    if (needsGuard(message, paths(changed))) {
      found.push(`${hash.slice(0, 9)} ${message.split("\n")[0]}`);
    }
  }
  return found;
});

const inHook = Effect.fnUntraced(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const message = yield* fs.readFileString(file);
  const staged = yield* git("diff", "--cached", "--name-only");
  return needsGuard(message, paths(staged)) ? [message.split("\n")[0]] : [];
});

const main = Effect.fn("fixGuard")(function* (target: string) {
  const found = yield* target.includes("..") ? inRange(target) : inHook(target);
  if (found.length > 0) {
    return yield* new ScriptFailure({
      message: `${found.join("\n")}\nA fix needs the test, lint rule, type or check that would have caught it. If nothing could, add a line "No guard: <why>" to the commit message.`,
    });
  }
  yield* Console.log("Every fix brings its guard.");
});

if (import.meta.main) {
  runScript(main(process.argv[2] ?? ""));
}
