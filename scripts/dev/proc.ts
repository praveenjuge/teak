/**
 * Bounded subprocess runner for repo scripts, on Effect's ChildProcess.
 *
 * The child leads its own process group, so the whole tree ends with it: a
 * timeout, an interrupted script (runMain interrupts on SIGINT and SIGTERM)
 * or a normal exit all signal the group, SIGTERM first and SIGKILL after
 * `exitGraceMs`. A CLI that starts a server and exits without waiting for it
 * would otherwise leave that server holding its port. Only the group created
 * here is signalled, so a process some other command started is never
 * touched.
 *
 * Timeouts succeed (never fail) with a nonzero exit and the timeout recorded
 * on stderr, so existing tail-extraction surfaces it. Spawn failures fail
 * with the spawner's PlatformError.
 */
import { Effect, Fiber, Option, Ref, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const GROUP_EXIT_GRACE_MS = 5000;

export interface RunCommandResult {
  exitCode: number;
  pid: number;
  stderr: string;
  stdout: string;
  timedOut: boolean;
}

export interface RunCommandOptions {
  cwd?: string;
  /**
   * The child's whole environment. Without it the child gets this process's
   * environment as it is when the command starts.
   */
  env?: Record<string, string | undefined>;
  /** How long descendants get to stop after SIGTERM before SIGKILL. */
  exitGraceMs?: number;
  /** Secrets go through stdin so they never appear in the process list. */
  stdin?: string;
  timeoutMs?: number;
}

const collect = (
  stream: Stream.Stream<Uint8Array, unknown>,
  into: Ref.Ref<string>
) =>
  stream.pipe(
    Stream.decodeText(),
    Stream.runForEach((chunk) => Ref.update(into, (text) => text + chunk)),
    Effect.ignore
  );

/** Runs `command` to completion; see the module comment. */
export const runCommand = Effect.fn("runCommand")(function* (
  command: readonly string[],
  opts?: RunCommandOptions
) {
  const [file = "", ...args] = command;
  const timeoutMs = opts?.timeoutMs ?? 180_000;
  const graceMs = opts?.exitGraceMs ?? GROUP_EXIT_GRACE_MS;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const handle = yield* spawner.spawn(
    ChildProcess.make(file, args, {
      cwd: opts?.cwd,
      detached: true,
      env: opts?.env,
      extendEnv: opts?.env === undefined,
      forceKillAfter: `${graceMs} millis`,
      stdin:
        opts?.stdin === undefined
          ? "ignore"
          : Stream.make(new TextEncoder().encode(opts.stdin)),
      stdout: "pipe",
      stderr: "pipe",
    })
  );
  const stdout = yield* Ref.make("");
  const stderr = yield* Ref.make("");
  const readers = yield* Effect.forkScoped(
    Effect.all(
      [collect(handle.stdout, stdout), collect(handle.stderr, stderr)],
      {
        concurrency: 2,
        discard: true,
      }
    )
  );
  const exited = yield* handle.exitCode.pipe(
    Effect.timeoutOption(`${timeoutMs} millis`)
  );
  const pid = Number(handle.pid);
  if (Option.isNone(exited)) {
    yield* handle
      .kill({ killSignal: "SIGKILL", forceKillAfter: "1 second" })
      .pipe(Effect.ignore);
    yield* Fiber.interrupt(readers);
    const note = `command timed out after ${timeoutMs}ms`;
    const err = yield* Ref.get(stderr);
    return {
      exitCode: 1,
      pid,
      stderr: err ? `${err}\n${note}` : note,
      stdout: yield* Ref.get(stdout),
      timedOut: true,
    } satisfies RunCommandResult;
  }
  // Settle the group as soon as the command exits, not after output EOF:
  // a leftover descendant holding an inherited pipe would otherwise keep
  // the readers waiting until the timeout.
  yield* handle
    .kill({ forceKillAfter: `${graceMs} millis` })
    .pipe(Effect.ignore);
  yield* Fiber.join(readers);
  return {
    exitCode: Number(exited.value),
    pid,
    stderr: yield* Ref.get(stderr),
    stdout: yield* Ref.get(stdout),
    timedOut: false,
  } satisfies RunCommandResult;
}, Effect.scoped);
