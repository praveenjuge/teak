#!/usr/bin/env bun
import { closeSync, openSync } from "node:fs";
import { join } from "node:path";
import { Console, Effect, FileSystem, Option } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { runScript, ScriptFailure } from "../lib/runtime.ts";
import {
  currentStack,
  isProcessAlive,
  type StackPhase,
  type StackState,
  stopOrphanedStack,
} from "../lib/stack-state.ts";
import { localStack } from "./local-stack/run.ts";
import { resolveWorktree, type WorktreePorts } from "./worktree-env.ts";

/**
 * `bun run dev`. scripts/lib/launch.ts installs the packages first when
 * they're missing, then runs this: the local stack
 * (scripts/dev/local-stack/run.ts) in the foreground or the background, and
 * the other surfaces against it under turbo.
 */

const ROOT = join(import.meta.dir, "../..");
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

export const CORE_TARGETS = new Set(["core:local"]);

export const TARGET_ALIASES: Record<string, string> = {
  "core-worker": "core:local",
};

const resolveTarget = (target: string): string =>
  TARGET_ALIASES[target] ?? target;

export const DEV_USAGE =
  "Usage: bun run dev [target] [--detach] [--status [--json] [--wait]] [--stop] [--all] [--check] [--headless]";

export const describeTargets = (): string =>
  [
    "Available dev targets:",
    "  web (default) — the local stack: the web app on the Core Worker and the WorkOS emulator, with a seeded account",
    "  docs — Docs site, against the local stack",
    "  extension — Chrome extension, against the local stack",
    "  cli — CLI, against the local stack",
    "  raycast — Raycast extension, against the local stack",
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

const stopOrphans = Effect.promise(() => stopOrphanedStack(ROOT)).pipe(
  Effect.flatMap((stopped) =>
    stopped
      ? // stderr, so `--status --json` keeps stdout to the JSON report.
        Console.error(
          "Cleaned up a stack left behind by a process that exited."
        )
      : Effect.void
  )
);

/** Polls `done` every `interval` until it holds or `timeoutMs` passes. */
const pollUntil = <E, R>(
  done: Effect.Effect<boolean, E, R>,
  interval: string,
  timeoutMs: number
) =>
  Effect.gen(function* () {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (yield* done) {
        return true;
      }
      yield* Effect.sleep(interval as `${number} millis`);
    }
    return yield* done;
  });

const stopStack = Effect.fn("stopStack")(function* () {
  yield* stopOrphans;
  const state = runningStack();
  if (!state) {
    yield* Console.log("No stack is running for this checkout.");
    return 0;
  }
  process.kill(state.pid, "SIGTERM");
  const stopped = yield* pollUntil(
    Effect.sync(() => !isProcessAlive(state.pid)),
    "200 millis",
    30_000
  );
  if (!stopped) {
    return yield* new ScriptFailure({
      message: `The stack (pid ${state.pid}) did not stop within 30s.`,
    });
  }
  yield* stopOrphans;
  yield* Console.log("Stopped this checkout's stack.");
  return 0;
});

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

const printStatus = Effect.fn("printStatus")(function* (args: DevArgs) {
  yield* stopOrphans;
  const ports = yield* resolveWorktree(ROOT);
  if (args.wait) {
    yield* pollUntil(
      Effect.sync(() => currentStack(ROOT).phase === "ready"),
      "2000 millis",
      STATUS_WAIT_MS
    );
  }
  const current = currentStack(ROOT);
  yield* Console.log(
    args.json
      ? JSON.stringify(statusReport(ports, current), null, 2)
      : describeStatus(ports, current.state)
  );
  if (args.wait && current.phase !== "ready") {
    return yield* new ScriptFailure({
      message: `✗ No stack was ready after ${STATUS_WAIT_MS / 1000}s. See .agents/.state/stack.log.`,
    });
  }
  return 0;
});

export const describeStatus = (
  ports: WorktreePorts,
  running: StackState | null
): string =>
  [
    `Teak dev stack for this checkout (${ports.namespace}): the web app on a local Core Worker and WorkOS emulator.`,
    ...(running
      ? describeRunning(running)
      : [
          "  Not running. Start it with `bun run dev --detach` (it returns once the app is ready and stays up until `bun run dev --stop`).",
        ]),
    `  Ports: web ${ports.web}, Core Worker ${ports.coreWorker} (the API at /api), docs ${ports.docs}, extension ${ports.extension}.`,
    "  A running stack records its URLs and sign-in in .agents/.state/stack.json and logs to .agents/.state/stack.log.",
  ].join("\n");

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
const runDetached = Effect.fn("runDetached")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  yield* stopOrphans;
  const logPath = DETACHED_LOG.replace(`${ROOT}/`, "");
  const running = runningStack();
  let started: Option.Option<ChildProcessSpawner.ChildProcessHandle> =
    Option.none();
  if (running) {
    if (!isDevStack(running)) {
      yield* Console.log(describeStatus(yield* resolveWorktree(ROOT), running));
      return yield* new ScriptFailure({
        message:
          "Another stack is using this checkout's ports; stop it with `bun run dev --stop` first.",
      });
    }
  } else {
    yield* fs.makeDirectory(join(ROOT, ".agents/.state"), { recursive: true });
    // The child gets its own copy of the descriptor, so this one closes
    // with the scope.
    const log = yield* Effect.acquireRelease(
      Effect.sync(() => openSync(DETACHED_LOG, "w")),
      (fd) => Effect.sync(() => closeSync(fd))
    );
    const [command = process.execPath, ...commandArgs] = localStackCommand();
    const child = yield* spawner.spawn(
      ChildProcess.make(command, commandArgs, {
        cwd: ROOT,
        detached: true,
        stdin: "ignore",
        stdout: log,
        stderr: log,
      })
    );
    // The stack outlives this command; `bun run dev --stop` stops it.
    yield* Effect.asVoid(child.unref);
    started = Option.some(child);
    yield* Console.log(
      `Starting the local stack in the background (pid ${child.pid}); its output goes to ${logPath}…`
    );
  }
  const deadline = Date.now() + DETACH_READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (Option.isSome(started) && !(yield* started.value.isRunning)) {
      const exitCode = yield* started.value.exitCode.pipe(
        Effect.orElseSucceed(() => 1)
      );
      const output = (yield* fs
        .readFileString(DETACHED_LOG)
        .pipe(Effect.orElseSucceed(() => ""))).trim();
      return yield* new ScriptFailure({
        message: `✗ The stack exited (code ${exitCode}) before it was ready:\n${output.split("\n").slice(-20).join("\n")}`,
      });
    }
    const state = runningStack();
    if (state?.ready) {
      yield* Console.log(describeStatus(yield* resolveWorktree(ROOT), state));
      return 0;
    }
    if (running && !state) {
      return yield* new ScriptFailure({
        message:
          "✗ The stack that was starting exited before it was ready. See .agents/.state/stack.log.",
      });
    }
    yield* Effect.sleep("1 second");
  }
  return yield* new ScriptFailure({
    message: `✗ The stack wasn't ready after ${DETACH_READY_TIMEOUT_MS / 1000}s; it is still starting. Check \`bun run dev --status\` and ${logPath}.`,
  });
}, Effect.scoped);

const describeCheck = (args: DevArgs): string => {
  if (usesWebStack(args)) {
    return `Would run the web app on a local Core Worker and WorkOS emulator, with a seeded account${args.detach ? ", in the background" : ""}`;
  }
  const command = buildDevCommand(args.target, {
    all: args.all,
    headless: args.headless,
  });
  return `Would ${needsStack(args) ? "start the local stack in the background if it isn't running, then " : ""}run${args.headless ? " (headless, TURBO_UI=false)" : ""}: ${command.join(" ")}`;
};

const runStackInForeground = Effect.fn("runStackInForeground")(function* () {
  yield* stopOrphans;
  const running = runningStack();
  if (running) {
    yield* Console.log(describeStatus(yield* resolveWorktree(ROOT), running));
    return 1;
  }
  return yield* localStack({ dev: true });
});

// The surfaces `bun run dev <target>` and `--all` run, under turbo, against
// the local stack: each finds its API through the override it already reads.
const surfaceEnv = Effect.fn("surfaceEnv")(function* () {
  const ports = yield* resolveWorktree(ROOT);
  const { state } = currentStack(ROOT);
  const api = state?.ready ? state.urls.apiOrigin : undefined;
  return {
    PORT: String(ports.web),
    DOCS_PORT: String(ports.docs),
    EXTENSION_PORT: String(ports.extension),
    ...(api
      ? {
          // The docs site and Raycast.
          TEAK_DEV_API_URL: api,
          // The CLI.
          TEAK_API_URL: api,
          // The extension.
          VITE_PUBLIC_API_URL: api,
        }
      : {}),
  };
});

const runSurfaces = Effect.fn("runSurfaces")(function* (args: DevArgs) {
  if (args.headless) {
    yield* Console.log(
      "dev --headless: streaming output, no interactive input."
    );
  }
  const [command = "turbo", ...commandArgs] = buildDevCommand(args.target, {
    all: args.all,
    headless: args.headless,
  });
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  // In this process group, so the terminal's Ctrl-C reaches turbo too.
  const surfaces = yield* spawner.spawn(
    ChildProcess.make(command, commandArgs, {
      cwd: ROOT,
      detached: false,
      env: {
        ...(yield* surfaceEnv()),
        ...(args.headless ? { TURBO_UI: "false" } : {}),
      },
      extendEnv: true,
      stdin: args.headless ? "ignore" : "inherit",
      stdout: "inherit",
      stderr: "inherit",
    })
  );
  return yield* surfaces.exitCode;
}, Effect.scoped);

export const main = Effect.fn("main")(function* (argv: string[]) {
  const args = yield* Effect.try({
    try: () => parseDevArgs(argv),
    catch: (error) =>
      new ScriptFailure({
        message: error instanceof Error ? error.message : String(error),
      }),
  });
  switch (args.action) {
    case "help":
      yield* Console.log(`${DEV_USAGE}\n\n${describeTargets()}`);
      return 0;
    case "stop":
      return yield* stopStack();
    case "status":
      return yield* printStatus(args);
    case "check":
      yield* Console.log(describeCheck(args));
      return 0;
    default:
      break;
  }
  if (usesWebStack(args)) {
    return args.detach ? yield* runDetached() : yield* runStackInForeground();
  }
  if (needsStack(args)) {
    yield* runDetached();
  }
  return yield* runSurfaces(args);
});

if (import.meta.main) {
  runScript(main(process.argv.slice(2)));
}
