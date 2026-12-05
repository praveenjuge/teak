#!/usr/bin/env bun
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  currentStack,
  isProcessAlive,
  type StackPhase,
  type StackState,
  stopOrphanedStack,
} from "../lib/stack-state.ts";
import { resolveWorktree, type WorktreePorts } from "./worktree-env.ts";

/**
 * `bun run dev` starts here. This module imports no installed packages, so it
 * can install them before it starts the local stack
 * (scripts/dev/local-stack/run.ts) or replaces itself with
 * scripts/dev/dev-main.ts, which runs the other surfaces against it.
 */

const ROOT = join(import.meta.dir, "../..");
const DEV_MAIN = join(ROOT, "scripts/dev/dev-main.ts");
const LOCAL_STACK = join(ROOT, "scripts/dev/local-stack/run.ts");

/**
 * The surfaces `bun run dev <target>` runs beside the local stack, by turbo
 * filter. The web app is the stack's own (`web`, the default).
 */
export const DEV_TARGETS: Record<string, string[]> = {
  docs: ["@teak/docs"],
  extension: ["@teak/extension"],
  cli: ["teak-cli"],
  raycast: ["./apps/raycast"],
};

export const CORE_TARGETS = new Set(["core", "core:local"]);

export const TARGET_ALIASES: Record<string, string> = {
  "core-worker": "core",
};

const resolveTarget = (target: string): string =>
  TARGET_ALIASES[target] ?? target;

/** Flags `bun run dev` had before it always ran the local stack. */
const RETIRED_FLAGS: Record<string, string> = {
  "--local": "`bun run dev` always runs the local stack now; drop --local.",
  "--push":
    "`bun run dev` no longer uses the shared Convex dev deployment, so there is nothing to push to; drop --push.",
  "--teak-api":
    "`bun run dev` always runs teak-api as the backend now; drop --teak-api.",
};

export const DEV_USAGE =
  "Usage: bun run dev [target] [--detach] [--status [--json] [--wait]] [--stop] [--all] [--check] [--headless]";

export const describeTargets = (): string =>
  [
    "Available dev targets:",
    "  web (default) — the local stack: the web app on teak-api, the Core Worker and the WorkOS emulator, with a seeded account",
    "  docs — Docs site, against the local stack",
    "  extension — Chrome extension, against the local stack",
    "  cli — CLI, against the local stack",
    "  raycast — Raycast extension, against the local stack",
    "  core — core-worker (development config, remote dev bindings)",
    "  core:local — core-worker (isolated Miniflare)",
    "  --all — the local stack and every surface",
  ].join("\n");

export interface DevArgs {
  action: "run" | "help" | "check" | "status" | "stop";
  all: boolean;
  detach: boolean;
  headless: boolean;
  json: boolean;
  target: string;
  wait: boolean;
}

export const parseDevArgs = (argv: string[]): DevArgs => {
  if (argv.includes("--help") || argv.includes("-h")) {
    return {
      action: "help",
      all: false,
      detach: false,
      headless: false,
      json: false,
      target: "web",
      wait: false,
    };
  }
  const retired = argv.find((arg) => RETIRED_FLAGS[arg]);
  if (retired) {
    throw new Error(RETIRED_FLAGS[retired]);
  }
  const flags = new Set([
    "--all",
    "--check",
    "--detach",
    "--headless",
    "--json",
    "--status",
    "--stop",
    "--wait",
  ]);
  const isTarget = (arg: string) =>
    arg === "web" ||
    Boolean(DEV_TARGETS[arg]) ||
    CORE_TARGETS.has(arg) ||
    Boolean(TARGET_ALIASES[arg]);
  const targets = argv.filter(isTarget);
  if (
    !argv.every((arg) => flags.has(arg) || isTarget(arg)) ||
    targets.length > 1
  ) {
    throw new Error(`Unknown dev target. ${describeTargets()}`);
  }
  const all = argv.includes("--all");
  const target = resolveTarget(targets[0] ?? "web");
  const detach = argv.includes("--detach");
  if (detach && (all || target !== "web")) {
    throw new Error("--detach applies only to the web stack");
  }
  let action: DevArgs["action"] = "run";
  if (argv.includes("--stop")) {
    action = "stop";
  } else if (argv.includes("--status")) {
    action = "status";
  } else if (argv.includes("--check")) {
    action = "check";
  }
  const json = argv.includes("--json");
  const wait = argv.includes("--wait");
  if ((json || wait) && action !== "status") {
    throw new Error("--json and --wait apply only to --status");
  }
  return {
    action,
    all,
    detach,
    headless: argv.includes("--headless"),
    json,
    target,
    wait,
  };
};

export const usesWebStack = (args: DevArgs): boolean =>
  args.target === "web" && !args.all;

/** Whether a target's surfaces call the local stack, which must run first. */
export const needsStack = (args: DevArgs): boolean =>
  args.all || Boolean(DEV_TARGETS[args.target]);

export const buildDevCommand = (
  target: string,
  opts?: { all?: boolean; headless?: boolean }
): string[] => {
  // Dev tasks are persistent but never interactive (no stdin), so stream
  // mode runs the same servers headlessly for agents and CI. Turbo's `auto`
  // log order groups output on GitHub Actions, which holds persistent task
  // logs until exit, so headless output pins `stream`.
  const ui = opts?.headless
    ? ["--ui=stream", "--log-order=stream"]
    : ["--ui=tui"];
  if (target === "core") {
    return ["bun", "run", "--filter", "@teak/core-worker", "dev"];
  }
  if (target === "core:local") {
    return ["bun", "run", "--filter", "@teak/core-worker", "dev:local"];
  }
  const filters = opts?.all
    ? Object.values(DEV_TARGETS).flat()
    : (DEV_TARGETS[target] ?? []);
  return [
    "turbo",
    "watch",
    "dev",
    ...ui,
    ...filters.flatMap((filter) => ["--filter", filter]),
  ];
};

const runningStack = (): StackState | null => {
  const { phase, state } = currentStack(ROOT);
  return phase === "gone" ? null : state;
};

const stopOrphans = async () => {
  if (await stopOrphanedStack(ROOT)) {
    // stderr, so `--status --json` keeps stdout to the JSON report.
    console.error("Cleaned up a stack left behind by a process that exited.");
  }
};

const stopStack = async (): Promise<number> => {
  await stopOrphans();
  const state = runningStack();
  if (!state) {
    console.log("No stack is running for this checkout.");
    return 0;
  }
  process.kill(state.pid, "SIGTERM");
  const deadline = Date.now() + 30_000;
  while (isProcessAlive(state.pid) && Date.now() < deadline) {
    await Bun.sleep(200);
  }
  if (isProcessAlive(state.pid)) {
    console.error(`The stack (pid ${state.pid}) did not stop within 30s.`);
    return 1;
  }
  await stopOrphanedStack(ROOT);
  console.log("Stopped this checkout's stack.");
  return 0;
};

const isDevStack = (running: StackState | null): boolean =>
  running?.mode === "dev";

const describeRunning = (running: StackState): string[] => {
  if (!isDevStack(running)) {
    return [
      `  An E2E run is using this checkout's ports (pid ${running.pid}); it stops when the run ends.`,
    ];
  }
  return [
    `  ${running.ready ? "Running" : "Starting"} at ${running.urls.appOrigin} (pid ${running.pid}). Stop it with \`bun run dev --stop\`.`,
    ...(running.notes ?? []).map((note) => `  ${note}`),
  ];
};

/**
 * What `bun run dev --status --json` prints: this checkout's ports and, while
 * one runs, its stack as recorded in .agents/.state/stack.json, without the
 * account's password (CI logs this output; the password stays in the file).
 * Scripts and workflows read this instead of parsing the file.
 */
export const statusReport = (
  ports: WorktreePorts,
  current: { phase: StackPhase; state: StackState | null }
) => {
  const stack = current.phase === "gone" ? null : current.state;
  const password = stack?.account?.password;
  return {
    checkout: ports.namespace,
    phase: current.phase,
    ports,
    stack:
      stack?.account && password
        ? {
            ...stack,
            account: { email: stack.account.email },
            // The sign-in note the text status prints carries it too.
            notes: stack.notes?.map((note) =>
              note.replaceAll(password, "<in .agents/.state/stack.json>")
            ),
          }
        : stack,
  };
};

// The E2E workflow waited this long for a cold stack before --wait existed.
const STATUS_WAIT_MS = 360_000;

const printStatus = async (args: DevArgs): Promise<number> => {
  await stopOrphans();
  const ports = await resolveWorktree(ROOT);
  const deadline = Date.now() + STATUS_WAIT_MS;
  let current = currentStack(ROOT);
  while (args.wait && current.phase !== "ready" && Date.now() < deadline) {
    await Bun.sleep(2000);
    current = currentStack(ROOT);
  }
  console.log(
    args.json
      ? JSON.stringify(statusReport(ports, current), null, 2)
      : describeStatus(ports, current.state)
  );
  if (args.wait && current.phase !== "ready") {
    console.error(
      `✗ No stack was ready after ${STATUS_WAIT_MS / 1000}s. See .agents/.state/stack.log.`
    );
    return 1;
  }
  return 0;
};

export const describeStatus = (
  ports: WorktreePorts,
  running: StackState | null
): string =>
  [
    `Teak dev stack for this checkout (${ports.namespace}): the web app on a local teak-api, Core Worker and WorkOS emulator.`,
    ...(running
      ? describeRunning(running)
      : [
          "  Not running. Start it with `bun run dev --detach` (it returns once the app is ready and stays up until `bun run dev --stop`).",
        ]),
    `  Ports: web ${ports.web}, teak-api ${ports.teakApi}, Core Worker ${ports.coreWorker}, docs ${ports.docs}, extension ${ports.extension}.`,
    "  A running stack records its URLs and sign-in in .agents/.state/stack.json and logs to .agents/.state/stack.log.",
  ].join("\n");

export type DevLaunch =
  | { kind: "check" | "help" | "status" | "stop" }
  | { detach: boolean; install: boolean; kind: "stack" }
  | { install: boolean; kind: "surfaces" };

export const planDevLaunch = (
  args: DevArgs,
  hasNodeModules: boolean
): DevLaunch => {
  if (args.action !== "run") {
    return { kind: args.action };
  }
  const install = !hasNodeModules;
  return usesWebStack(args)
    ? { detach: args.detach, install, kind: "stack" }
    : { install, kind: "surfaces" };
};

export const devMainCommand = (argv: string[]): string[] => [
  process.execPath,
  "--no-env-file",
  DEV_MAIN,
  ...argv,
];

const installPackages = (): number => {
  console.log("Installing packages…");
  const install = Bun.spawnSync(["bun", "ci"], {
    cwd: ROOT,
    stdout: "inherit",
    stderr: "inherit",
  });
  return install.exitCode ?? 1;
};

const DETACHED_LOG = join(ROOT, ".agents/.state/dev-detached.log");
// A first run with Docker builds both Container images before it is ready.
const DETACH_READY_TIMEOUT_MS = 1_200_000;

export const localStackCommand = (): string[] => [
  process.execPath,
  "--no-env-file",
  LOCAL_STACK,
  "--dev",
];

/**
 * Starts the local dev stack in the background, or finds it running, and
 * returns once it is ready.
 */
const runDetached = async (): Promise<number> => {
  await stopOrphans();
  const logPath = DETACHED_LOG.replace(`${ROOT}/`, "");
  let exitCode: number | null = null;
  const running = runningStack();
  if (running) {
    if (!isDevStack(running)) {
      console.log(describeStatus(await resolveWorktree(ROOT), running));
      console.error(
        "Another stack is using this checkout's ports; stop it with `bun run dev --stop` first."
      );
      return 1;
    }
  } else {
    mkdirSync(join(ROOT, ".agents/.state"), { recursive: true });
    const log = openSync(DETACHED_LOG, "w");
    const [command = process.execPath, ...commandArgs] = localStackCommand();
    const child = spawn(command, commandArgs, {
      cwd: ROOT,
      detached: true,
      stdio: ["ignore", log, log],
    });
    child.on("exit", (code) => {
      exitCode = code ?? 1;
    });
    child.unref();
    console.log(
      `Starting the local stack in the background (pid ${child.pid}); its output goes to ${logPath}…`
    );
  }
  const deadline = Date.now() + DETACH_READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (exitCode !== null) {
      const output = readFileSync(DETACHED_LOG, "utf-8").trim();
      console.error(
        `✗ The stack exited (code ${exitCode}) before it was ready:\n${output.split("\n").slice(-20).join("\n")}`
      );
      return 1;
    }
    const state = runningStack();
    if (state?.ready) {
      console.log(describeStatus(await resolveWorktree(ROOT), state));
      return 0;
    }
    if (running && !state) {
      console.error(
        "✗ The stack that was starting exited before it was ready. See .agents/.state/stack.log."
      );
      return 1;
    }
    await Bun.sleep(1000);
  }
  console.error(
    `✗ The stack wasn't ready after ${DETACH_READY_TIMEOUT_MS / 1000}s; it is still starting. Check \`bun run dev --status\` and ${logPath}.`
  );
  return 1;
};

const describeCheck = (args: DevArgs): string => {
  if (usesWebStack(args)) {
    return `Would run the web app on a local teak-api, Core Worker and WorkOS emulator, with a seeded account${args.detach ? ", in the background" : ""}`;
  }
  const command = buildDevCommand(args.target, {
    all: args.all,
    headless: args.headless,
  });
  return `Would ${needsStack(args) ? "start the local stack in the background if it isn't running, then " : ""}run${args.headless ? " (headless, TURBO_UI=false)" : ""}: ${command.join(" ")}`;
};

const runStackInForeground = async (): Promise<number> => {
  await stopOrphans();
  const running = runningStack();
  if (running) {
    console.log(describeStatus(await resolveWorktree(ROOT), running));
    return 1;
  }
  const [command = process.execPath, ...commandArgs] = localStackCommand();
  const child = spawn(command, commandArgs, { cwd: ROOT, stdio: "inherit" });
  return await new Promise<number>((resolve) =>
    child.once("exit", (code) => resolve(code ?? 1))
  );
};

const main = async (argv: string[]): Promise<number> => {
  let args: DevArgs;
  try {
    args = parseDevArgs(argv);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
  const launch = planDevLaunch(args, existsSync(join(ROOT, "node_modules")));
  switch (launch.kind) {
    case "help":
      console.log(`${DEV_USAGE}\n\n${describeTargets()}`);
      return 0;
    case "stop":
      return await stopStack();
    case "status":
      return await printStatus(args);
    case "check":
      console.log(describeCheck(args));
      return 0;
    default:
      break;
  }
  if (launch.install) {
    const installed = installPackages();
    if (installed !== 0) {
      return installed;
    }
  }
  if (launch.kind === "stack") {
    return launch.detach ? await runDetached() : await runStackInForeground();
  }
  if (needsStack(args)) {
    const started = await runDetached();
    if (started !== 0) {
      return started;
    }
  }
  if (!process.execve) {
    console.error(
      "bun run dev needs process.execve, which this platform lacks."
    );
    return 1;
  }
  return process.execve(process.execPath, devMainCommand(argv));
};

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2));
}
