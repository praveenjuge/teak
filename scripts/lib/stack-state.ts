/**
 * The state file a running stack records, and the process helpers that start
 * and stop one. `bun run dev` and the E2E suite run the same local stack
 * (scripts/dev/local-stack) and share them, so each refuses to start on the
 * other's ports and either can be stopped after a crash.
 *
 * The e2e CLI loads this file under Node (packages/tests/src/helpers/env.ts),
 * so it uses only `node:` modules and Effect, no Bun APIs. The readers stay
 * synchronous for those callers; what can throw goes through `Result.try`.
 */

import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { Effect, Result, Schedule } from "effect";
import type { WorktreePorts } from "../dev/worktree-env.ts";

export interface StackUrls {
  /** The Core Worker's API, which every client calls (`/v1/healthz`). */
  apiOrigin: string;
  appOrigin: string;
  emulatorOrigin: string;
}

export const stackStatePath = (root: string): string =>
  join(root, ".agents/.state/stack.json");

export interface StackState {
  account?: { email: string; password: string };
  groups: number[];
  logPath: string;
  /** `bun run dev` (kept between runs, seeded) or the E2E suite's (fresh). */
  mode: "dev" | "e2e";
  notes?: string[];
  pid: number;
  ports: WorktreePorts;
  ready: boolean;
  startedAt: string;
  urls: StackUrls;
}

export const recordStartingStack = (
  root: string,
  fields: Omit<StackState, "ready" | "startedAt">
): { save: () => void; state: StackState } => {
  const path = stackStatePath(root);
  const state: StackState = {
    ...fields,
    ready: false,
    startedAt: new Date().toISOString(),
  };
  const save = () => writeFileSync(path, `${JSON.stringify(state, null, 2)}\n`);
  mkdirSync(dirname(path), { recursive: true });
  save();
  return { save, state };
};

export const readStackState = (root: string): StackState | null => {
  const path = stackStatePath(root);
  if (!existsSync(path)) {
    return null;
  }
  const parsed = Result.try((): unknown =>
    JSON.parse(readFileSync(path, "utf-8"))
  );
  return Result.isSuccess(parsed) && isStackState(parsed.success)
    ? parsed.success
    : null;
};

const isStackState = (value: unknown): value is StackState => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const state = value as Partial<StackState>;
  return (
    typeof state.pid === "number" &&
    (state.mode === "dev" || state.mode === "e2e") &&
    typeof state.urls === "object" &&
    // biome-ignore lint/suspicious/noUnnecessaryConditions: the state file is parsed JSON, and typeof null is "object".
    state.urls !== null &&
    typeof state.urls.appOrigin === "string" &&
    typeof state.urls.apiOrigin === "string"
  );
};

const validPid = (pid: unknown): pid is number =>
  typeof pid === "number" && Number.isInteger(pid) && pid > 1;

// Signal 0 checks existence. Only ESRCH proves the target is gone; EPERM
// means it exists but belongs to someone else.
const exists = (target: number): boolean =>
  Result.match(
    Result.try(() => process.kill(target, 0)),
    {
      onFailure: (error) => (error as NodeJS.ErrnoException).code !== "ESRCH",
      onSuccess: () => true,
    }
  );

export const isProcessAlive = (pid: number): boolean =>
  validPid(pid) && exists(pid);

// Command lines of live processes, so a PID reused after a crash or reboot
// is never mistaken for the stack. Null when `ps` can't run (an image
// without procps), which proves nothing either way.
const commands = ():
  | { command: string; pgid: number; pid: number }[]
  | null => {
  const output = Result.try(() =>
    execFileSync("ps", ["-axo", "pid=,pgid=,command="], { encoding: "utf-8" })
  );
  return Result.isFailure(output)
    ? null
    : output.success.split("\n").flatMap((line) => {
        const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
        return match
          ? [
              {
                pid: Number(match[1]),
                pgid: Number(match[2]),
                command: match[3],
              },
            ]
          : [];
      });
};

const STACK_OWNERS = [
  "scripts/dev/dev.ts",
  "scripts/dev/local-stack/run.ts",
  // The e2e suite runs the stack in its own process.
  "run-local-suite.ts",
];
const STACK_MEMBERS = ["vite", "workerd"];

/**
 * The recorded owner is alive and is still a Teak stack process. Without
 * `ps` only liveness can be checked, so a live PID counts as the stack and
 * its state is never treated as orphaned.
 */
export const isStackRunning = (state: StackState): boolean => {
  if (!isProcessAlive(state.pid)) {
    return false;
  }
  const list = commands();
  return (
    list === null ||
    list.some(
      (entry) =>
        entry.pid === state.pid &&
        STACK_OWNERS.some((owner) => entry.command.includes(owner))
    )
  );
};

export type StackPhase = "gone" | "ready" | "starting" | "stopped";

/**
 * The one reading of the stack that every status check shares (`bun run dev
 * --status`, both doctors, the native apps' E2E sessions): nothing recorded,
 * recorded but its owner is gone, or alive and starting or ready.
 */
export const currentStack = (
  root: string
): { phase: StackPhase; state: StackState | null } => {
  const state = readStackState(root);
  if (!state) {
    return { phase: "stopped", state: null };
  }
  if (!isStackRunning(state)) {
    return { phase: "gone", state };
  }
  return { phase: state.ready ? "ready" : "starting", state };
};

// A process group the stack started, if any of its members is still a Vite or
// workerd process. Without `ps` membership can't be proven, and a
// group ID may have been reused, so the group is never signaled.
const groupAlive = (group: number): boolean => {
  if (!(validPid(group) && exists(-group))) {
    return false;
  }
  const list = commands();
  return (
    list?.some(
      (entry) =>
        entry.pgid === group &&
        STACK_MEMBERS.some((member) => entry.command.includes(member))
    ) ?? false
  );
};

const signalGroup = (group: number, signal: NodeJS.Signals): boolean =>
  Result.getOrElse(
    Result.try(() => process.kill(-group, signal)),
    () => false
  );

/** Interrupts a group, waits up to 15s for it to go, then force-stops it. */
const stopStackGroup = (group: number) =>
  Effect.gen(function* () {
    signalGroup(group, "SIGINT");
    yield* Effect.sync(() => groupAlive(group)).pipe(
      Effect.repeat({
        schedule: Schedule.spaced("200 millis"),
        until: (alive) => !alive,
      }),
      Effect.timeoutOption("15 seconds")
    );
    if (groupAlive(group)) {
      signalGroup(group, "SIGKILL");
    }
  });

/**
 * Stops what a stack left running when its owner died without cleaning up,
 * and forgets its state. False when there was nothing orphaned.
 */
export const stopOrphanedStack = (root: string) =>
  Effect.gen(function* () {
    const state = readStackState(root);
    if (!state || isStackRunning(state)) {
      return false;
    }
    yield* Effect.forEach(state.groups.filter(groupAlive), stopStackGroup, {
      discard: true,
    });
    rmSync(stackStatePath(root), { force: true });
    return true;
  });
