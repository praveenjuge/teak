#!/usr/bin/env bun
// `bun run check:backend`: the quick check to run while changing the backend.
// Types in every workspace, lint and format on the changed files, and the Core
// Worker tests whose imports reach a changed file, all at once. It prints one
// line per check, and the output of what failed. `bun run verify` stays the
// check before a push.
import { join } from "node:path";
import { Clock, Console, Effect, FileSystem } from "effect";
import { type RunCommandResult, runCommand } from "../dev/proc.ts";
import { runScript, ScriptFailure } from "../lib/runtime.ts";
import { GitFailed } from "./check-lockfile.ts";

const ROOT = join(import.meta.dir, "../..");
const WORKER = "apps/core-worker/";
const TEST_DIRS = ["src", "container/src", "fetcher/src", "mcp-app/src"];

/** Starts a real browser, which takes longer than the other tests together. */
export const BROWSER_TEST = "src/rendering.test.ts";
/**
 * What the browser test proves. Unit Tests runs it when these change, or the
 * locked Wrangler, whose browser it is; Daily runs it once a day.
 */
export const BROWSER_CODE = [
  "src/media",
  "src/pageArchive",
  BROWSER_TEST,
  "src/test/localBrowserRun.ts",
].map((path) => `${WORKER}${path}`);
const inBrowserCode = (path: string): boolean =>
  BROWSER_CODE.some((code) => path === code || path.startsWith(`${code}/`));

/** Reached by reading or preloading, so Bun can't follow an import to it. */
const readByTests = (path: string): boolean =>
  path === "bun.lock" ||
  (path.startsWith(WORKER) &&
    (!/\.(?:[cm]?tsx?|sql|md)$/.test(path) ||
      path === `${WORKER}src/test/workersRuntime.ts` ||
      path === `${WORKER}src/test/v1Answers.ts`));

export interface TestPlan {
  readonly args: string[];
  readonly skipsBrowser: boolean;
}

/** The `bun test` arguments for these changed files, from `base` on. */
export const testPlan = (changed: string[], base: string): TestPlan => {
  const all = changed.some(readByTests);
  const skipsBrowser = !(all || changed.some(inBrowserCode));
  return {
    args: [
      "test",
      "--parallel",
      "--no-isolate",
      "--only-failures",
      ...(all ? [] : [`--changed=${base}`]),
      ...(skipsBrowser ? [`--path-ignore-patterns=${BROWSER_TEST}`] : []),
      ...TEST_DIRS,
    ],
    skipsBrowser,
  };
};

/** One log entry of the Worker's, printed as an object over several lines. */
const LOG_ENTRY = /^\{\n(?: {2}.*\n)+\}\n/gm;
const MOST_LINES = 200;

/** Only the test files that failed, without the logs between the failures. */
export const failedTests = (output: string): string => {
  const blocks = output
    .replace(LOG_ENTRY, "")
    .split(/^(?=\S+\.test\.tsx?:$)/m)
    .filter((block) => /^\(fail\)|^error:|^# Unhandled/m.test(block));
  const lines = (blocks.length > 0 ? blocks.join("") : output)
    .trim()
    .split("\n");
  return lines.length > MOST_LINES
    ? [
        ...lines.slice(0, MOST_LINES),
        `... and ${lines.length - MOST_LINES} more lines`,
      ].join("\n")
    : lines.join("\n");
};

export const testSummary = (output: string): string =>
  /^Ran (\d+ tests? across \d+ files?)/m.exec(output)?.[1] ?? "no tests ran";

const git = Effect.fnUntraced(function* (args: string[]) {
  const result = yield* runCommand(["git", ...args], {
    cwd: ROOT,
    timeoutMs: 60_000,
  });
  if (result.exitCode !== 0) {
    return yield* new GitFailed({
      message: `git ${args.join(" ")} failed: ${result.stderr}`,
    });
  }
  return result.stdout;
});

const paths = (output: string) => output.split("\0").filter(Boolean);

interface Report {
  readonly detail: string;
  readonly name: string;
  readonly ok: boolean;
  readonly output: string;
}

const check = Effect.fnUntraced(function* (
  name: string,
  command: string[],
  cwd: string,
  read: (result: RunCommandResult) => { detail: string; output: string }
) {
  const started = yield* Clock.currentTimeMillis;
  const result = yield* runCommand(command, { cwd, timeoutMs: 300_000 });
  const seconds = ((yield* Clock.currentTimeMillis) - started) / 1000;
  const { detail, output } = read(result);
  const report: Report = {
    detail: `${detail}${detail ? ", " : ""}${seconds.toFixed(0)}s`,
    name,
    ok: result.exitCode === 0,
    output,
  };
  return report;
});

const everything = ({ stdout, stderr }: RunCommandResult) => ({
  detail: "",
  output: `${stdout}${stderr}`.trim(),
});

const main = Effect.fn("checkBackend")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const base = (yield* git(["merge-base", "HEAD", "origin/main"])).trim();
  const changed = [
    ...paths(yield* git(["diff", "--name-only", "--no-renames", "-z", base])),
    ...paths(yield* git(["ls-files", "--others", "--exclude-standard", "-z"])),
  ];
  if (changed.length === 0) {
    yield* Console.log("Nothing has changed since origin/main.");
    return;
  }
  const present = yield* Effect.filter(changed, (path) =>
    fs.exists(join(ROOT, path))
  );
  const plan = testPlan(changed, base);

  const reports = yield* Effect.all(
    [
      check("types", [process.execPath, "run", "types"], ROOT, everything),
      check(
        "lint",
        [process.execPath, "lint", "--no-script", `--changed=${base}`],
        ROOT,
        everything
      ),
      check(
        "format",
        [
          join(ROOT, "node_modules/.bin/biome"),
          "check",
          "--no-errors-on-unmatched",
          ...present,
        ],
        ROOT,
        everything
      ),
      check(
        "tests",
        [process.execPath, ...plan.args],
        join(ROOT, WORKER),
        ({ stdout, stderr }) => ({
          detail: testSummary(stderr),
          output: failedTests(stderr || stdout),
        })
      ),
    ],
    { concurrency: "unbounded" }
  );

  for (const { detail, name, ok, output } of reports) {
    if (!ok) {
      yield* Console.log(`${output}\n`);
    }
    yield* Console.log(`${ok ? "ok  " : "FAIL"} ${name} (${detail})`);
  }
  if (plan.skipsBrowser) {
    yield* Console.log(`     left out ${BROWSER_TEST}, which needs a browser`);
  }
  if (reports.some(({ ok }) => !ok)) {
    return yield* new ScriptFailure({ message: "" });
  }
});

if (import.meta.main) {
  runScript(main());
}
