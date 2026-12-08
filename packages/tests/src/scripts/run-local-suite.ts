#!/usr/bin/env bun
// `bun run e2e`: starts this checkout's local stack (scripts/dev/local-stack),
// warms it up while it builds the browser extension, runs the Chromium,
// extension and WebKit suites (or the e2e arguments given), and stops it.
// `bun run e2e:stack` (`stack`) only runs the stack. `bun run e2e:explore`
// (`explore`) runs `e2e explore` on it instead, signed in as the explorer
// (e2e.explore.config.ts), with any further arguments.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { runLocalStack } from "@teak/scripts/dev/local-stack/run";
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

const e2e = (args: string[], env: NodeJS.ProcessEnv) =>
  new Promise<number>((resolve) => {
    const child = spawn("bunx", ["e2e", ...args], {
      cwd: TESTS,
      env: { ...env, E2E_TELEMETRY_DISABLED: "1" },
      stdio: "inherit",
    });
    child.once("exit", (code) => resolve(code ?? 1));
  });

const suite = async (env: NodeJS.ProcessEnv): Promise<number> => {
  const extensionBuild = runs.some((args) => args.includes(EXTENSION_CONFIG))
    ? buildExtension(stackEnv.apiUrl).then(
        () => 0,
        (error: unknown) => {
          console.error(error);
          return 1;
        }
      )
    : Promise.resolve(0);
  let exitCode = await e2e(["run", "--config", "e2e.warmup.config.ts"], env);
  exitCode ||= await extensionBuild;
  if (exitCode === 0) {
    for (const args of runs) {
      const code = await e2e(args, env);
      exitCode ||= code;
    }
  }
  return exitCode;
};

process.exit(await runLocalStack(stackOnly ? {} : { whileUp: suite }));
