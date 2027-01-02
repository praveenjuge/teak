#!/usr/bin/env bun
/**
 * Runs each test file a push added or changed ten times over, so a test that
 * fails now and then fails here and not a week later.
 *
 *   bun scripts/ci/repeat-changed-tests.ts <base commit>
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Console, Effect } from "effect";
import { runCommand } from "../dev/proc.ts";
import { runScript, ScriptFailure } from "../lib/runtime.ts";
import { workspaceDirectories } from "../repo/workspaces.ts";

const ROOT = join(import.meta.dir, "../..");
const TIMES = 10;
/** A push that touches more is a rename or a reformat. */
const MOST_FILES = 40;
/** These need Docker or a browser, and have jobs of their own. */
const ELSEWHERE =
  /^apps\/backend\/(?:container|fetcher)\/|\/rendering\.test\.ts$/;

export const testsToRepeat = (
  paths: readonly string[],
  workspaces: readonly string[]
): { dir: string; files: string[] }[] => {
  const tests = paths
    .filter((path) => /\.test\.tsx?$/.test(path) && !ELSEWHERE.test(path))
    .slice(0, MOST_FILES);
  return workspaces.flatMap((dir) => {
    const files = tests
      .filter((path) => path.startsWith(`${dir}/`))
      .map((path) => `./${path.slice(dir.length + 1)}`);
    return files.length > 0 ? [{ dir, files }] : [];
  });
};

/** Flags whose value is the next word. */
const WITH_VALUE = ["--conditions", "--timeout"];

/** What the workspace's own `test` script passes, such as `--conditions`. */
export const testFlags = (root: string, dir: string): string[] => {
  const { scripts } = JSON.parse(
    readFileSync(join(root, dir, "package.json"), "utf8")
  ) as { scripts?: { test?: string } };
  const [, args = ""] = (scripts?.test ?? "").split("bun test");
  const words = args.trim().split(/\s+/);
  return words.filter(
    (word, index) =>
      word.startsWith("--") || WITH_VALUE.includes(words[index - 1] ?? "")
  );
};

const main = Effect.fn("repeatChangedTests")(function* (base: string) {
  const diff = yield* runCommand(
    ["git", "diff", "--name-only", "--diff-filter=AMR", base, "HEAD"],
    { cwd: ROOT, timeoutMs: 60_000 }
  );
  if (diff.exitCode !== 0) {
    return yield* new ScriptFailure({ message: diff.stderr });
  }
  const failed: string[] = [];
  for (const { dir, files } of testsToRepeat(
    diff.stdout.split("\n"),
    workspaceDirectories(ROOT)
  )) {
    yield* Console.log(`${dir}: ${files.join(" ")}`);
    const command = [
      process.execPath,
      "--no-env-file",
      "test",
      ...testFlags(ROOT, dir),
      ...files,
    ];
    // A process each: some tests are about what a module keeps once loaded.
    for (let time = 0; time < TIMES; time += 1) {
      const run = yield* runCommand(command, {
        cwd: join(ROOT, dir),
        timeoutMs: 120_000,
      });
      if (run.exitCode !== 0) {
        yield* Console.error(`${run.stdout}${run.stderr}`);
        failed.push(dir);
        break;
      }
    }
  }
  if (failed.length > 0) {
    return yield* new ScriptFailure({
      message: `A changed test in ${failed.join(", ")} doesn't pass ${TIMES} times in a row.`,
    });
  }
});

if (import.meta.main) {
  runScript(main(process.argv[2] ?? "HEAD^1"));
}
