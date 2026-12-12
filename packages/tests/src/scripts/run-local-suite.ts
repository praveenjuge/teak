#!/usr/bin/env bun
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { localStack } from "@teak/scripts/dev/local-stack/run";
import { runScript } from "@teak/scripts/lib/runtime";
// `bun run e2e`: starts this checkout's local stack (scripts/dev/local-stack),
// warms it up while it builds the browser extension, runs the Chromium,
// extension and WebKit suites (or the e2e arguments given), and stops it.
// `bun run e2e:stack` (`stack`) only runs the stack. `bun run e2e:explore`
// (`explore`) runs `e2e explore` on it instead, signed in as the explorer
// (e2e.explore.config.ts), with any further arguments.
import { Console, Effect } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { buildExtension } from "../config/extension";
import { readTimings } from "../config/shards";
import { env as stackEnv } from "../helpers/env";

const TESTS = join(import.meta.dir, "../..");

// e2e starts the slowest files first from its timings history, which a fresh
// CI checkout lacks; seed it from the committed per-file seconds.
const CHROMIUM_HISTORY = join(TESTS, ".e2e/chromium/timings.json");
if (!existsSync(CHROMIUM_HISTORY)) {
  const files = Object.fromEntries(
    Object.entries(readTimings()).map(([file, seconds]) => [
      `chromium::${file}`,
      seconds * 1000,
    ])
  );
  mkdirSync(dirname(CHROMIUM_HISTORY), { recursive: true });
  writeFileSync(
    CHROMIUM_HISTORY,
    JSON.stringify({ schemaVersion: "timings-1", files })
  );
}
const mode = process.argv[2];
const stackOnly = mode === "stack";
const exploring = mode === "explore";
// `bun run e2e -- --grep x` may pass the separator through.
const e2eArgs = stackOnly
  ? []
  : process.argv
      .slice(exploring ? 3 : 2)
      .filter((arg, index) => index > 0 || arg !== "--");

const suiteRuns = (): string[][] => {
  if (exploring) {
    return [
      [
        "explore",
        "--config",
        "e2e.explore.config.ts",
        "--session",
        "explorer",
        ...e2eArgs,
      ],
    ];
  }
  if (e2eArgs.length > 0) {
    return [["run", ...e2eArgs]];
  }
  return [
    ["run", "--config", "e2e.config.ts"],
    ["run", "--config", "e2e.extension.config.ts"],
    ["run", "--config", "e2e.webkit.config.ts"],
  ];
};
const runs = suiteRuns();
const EXTENSION_CONFIG = "e2e.extension.config.ts";

const e2e = Effect.fn("e2e")(function* (
  args: string[],
  env: NodeJS.ProcessEnv
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return yield* spawner.exitCode(
    ChildProcess.make("bunx", ["e2e", ...args], {
      cwd: TESTS,
      env: { ...env, E2E_TELEMETRY_DISABLED: "1" },
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    })
  );
});

const suite = Effect.fn("suite")(function* (env: NodeJS.ProcessEnv) {
  const extensionBuild = runs.some((args) => args.includes(EXTENSION_CONFIG))
    ? buildExtension(stackEnv.apiUrl).pipe(
        Effect.as(0),
        Effect.catch((error) => Console.error(error).pipe(Effect.as(1)))
      )
    : Effect.succeed(0);
  const [warmup, build] = yield* Effect.all(
    [e2e(["run", "--config", "e2e.warmup.config.ts"], env), extensionBuild],
    { concurrency: 2 }
  );
  let exitCode = warmup || build;
  if (exitCode === 0) {
    for (const args of runs) {
      const code = yield* e2e(args, env);
      exitCode ||= code;
    }
  }
  return exitCode;
});

runScript(localStack(stackOnly ? {} : { whileUp: suite }));
