#!/usr/bin/env bun
/**
 * Runs package.json scripts across the workspaces:
 *
 *   bun scripts/repo/run-tasks.ts [--affected] <task>...
 *
 * The git-ignored generated files are written first, because type checks, tests
 * and builds read them. Then as many tasks run at once as there are cores, all
 * of them even after one fails, each printing one line, and the output of what
 * failed. `--affected` keeps to the workspaces this branch's changes reach
 * (affected.ts).
 */
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { Clock, Console, Effect } from "effect";
import { runCommand } from "../dev/proc.ts";
import { runScript, ScriptFailure } from "../lib/runtime.ts";
import {
  affectedWorkspaces,
  changedFiles,
  readWorkspaces,
  type Workspace,
} from "./affected.ts";

const ROOT = join(import.meta.dir, "../..");
const TASK_TIMEOUT_MS = 1_200_000;

/** Checks that span the repo, so they run whatever changed. */
const ALWAYS = new Set(["test:repo"]);

// The slowest tasks start first, so none is left running alone at the end.
const SLOWEST = [
  "apps/docs",
  "apps/cli",
  "apps/backend",
  "apps/web",
  "packages/sdk",
];

export interface Job {
  readonly dir: string;
  readonly name: string;
  readonly task: string;
}

export const planJobs = (
  tasks: readonly string[],
  workspaces: readonly Workspace[],
  only?: readonly string[]
): Job[] => {
  const rank = ({ dir }: Job) => {
    const index = SLOWEST.indexOf(dir);
    return index === -1 ? SLOWEST.length : index;
  };
  return tasks
    .flatMap((task) =>
      workspaces
        .filter(({ scripts }) => task in scripts)
        .filter(({ dir }) => !only || only.includes(dir) || ALWAYS.has(task))
        // The web app's build builds the docs site it serves.
        .filter(({ dir }) => !(task === "build" && dir === "apps/docs"))
        .map(({ dir, name }) => ({ dir, name, task }))
    )
    .sort((a, b) => rank(a) - rank(b));
};

/**
 * Teak's own settings. Exported in the shell, they would change what a test
 * sees; only a build takes them.
 */
const TEAK_SETTING = /^(?:POSTHOG|TEAK|VITE_PUBLIC|WORKOS|WXT)_/;

/**
 * `git commit -a` points these at the commit in progress, by a path from the
 * repository's root. A test's own git commands would then read or write the
 * wrong repository.
 */
const GIT_HOOK = /^GIT_(?:DIR|INDEX_FILE|PREFIX|WORK_TREE)$/;

export const taskEnv = (
  task: string,
  env: Readonly<Record<string, string | undefined>>
): Record<string, string | undefined> =>
  Object.fromEntries(
    Object.entries(env).filter(
      ([name]) =>
        !GIT_HOOK.test(name) && (task === "build" || !TEAK_SETTING.test(name))
    )
  );

const runJob = Effect.fnUntraced(function* ({ dir, name, task }: Job) {
  const started = yield* Clock.currentTimeMillis;
  const { exitCode, stderr, stdout } = yield* runCommand(
    [process.execPath, "run", task],
    {
      cwd: join(ROOT, dir),
      env: taskEnv(task, process.env),
      timeoutMs: TASK_TIMEOUT_MS,
    }
  );
  const seconds = ((yield* Clock.currentTimeMillis) - started) / 1000;
  const ok = exitCode === 0;
  if (!ok) {
    yield* Console.log(`\n${stdout}${stderr}`.trimEnd());
  }
  yield* Console.log(
    `${ok ? "ok  " : "FAIL"} ${name} ${task} (${seconds.toFixed(1)}s)`
  );
  return ok ? [] : [`${name} ${task}`];
});

/**
 * Whose `generate` writes committed files. A check that rewrote those would
 * hide a stale one from the test that looks for it.
 */
const WRITES_COMMITTED = ["@teak/api", "@teak/scripts"];

/** Writes the git-ignored files that the other tasks read. */
export const generate = Effect.fn("generate")(function* () {
  const { exitCode, stderr, stdout } = yield* runCommand(
    [
      process.execPath,
      "run",
      ...["*", ...WRITES_COMMITTED.map((name) => `!${name}`)].flatMap(
        (filter) => ["--filter", filter]
      ),
      "generate",
    ],
    { cwd: ROOT, timeoutMs: 120_000 }
  );
  if (exitCode !== 0) {
    return yield* new ScriptFailure({
      message: `${stdout}${stderr}\nCouldn't write the generated files.`,
    });
  }
});

export const runTasks = Effect.fn("runTasks")(function* (
  tasks: readonly string[],
  only?: readonly string[]
) {
  const jobs = planJobs(tasks, yield* readWorkspaces(ROOT), only);
  const failed = (yield* Effect.forEach(jobs, runJob, {
    concurrency: availableParallelism(),
  })).flat();
  if (failed.length > 0) {
    return yield* new ScriptFailure({
      message: `\n${failed.length} of ${jobs.length} failed: ${failed.join(", ")}`,
    });
  }
});

const main = Effect.fn("main")(function* (argv: string[]) {
  const tasks = argv.filter((arg) => !arg.startsWith("--"));
  const flags = argv.filter((arg) => arg.startsWith("--"));
  const workspaces = yield* readWorkspaces(ROOT);
  const unknown = [
    ...flags.filter((flag) => flag !== "--affected"),
    ...tasks.filter(
      (task) => !workspaces.some(({ scripts }) => task in scripts)
    ),
  ];
  if (tasks.length === 0 || unknown.length > 0) {
    return yield* new ScriptFailure({
      code: 2,
      message: `${unknown.length > 0 ? `No workspace has: ${unknown.join(", ")}\n` : ""}Usage: bun scripts/repo/run-tasks.ts [--affected] <task>...`,
    });
  }
  if (flags.length === 0) {
    yield* generate();
    return yield* runTasks(tasks);
  }
  const { base, files } = yield* changedFiles(ROOT);
  const only = affectedWorkspaces(files, workspaces);
  yield* Console.log(
    `${files.length} files changed since ${base.slice(0, 9)}, reaching ${only.length} of ${workspaces.length} workspaces${only.length > 0 ? `: ${only.join(", ")}` : ""}`
  );
  yield* generate();
  return yield* runTasks(tasks, only);
});

if (import.meta.main) {
  runScript(main(process.argv.slice(2)));
}
