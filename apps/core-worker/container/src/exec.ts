import { Clock, Duration, Effect, Result } from "effect";
import type { CheckedCommand } from "./args";

export const ADDRESS_SPACE_BYTES = 1_073_741_824;
export const MAX_OPEN_FILES = 64;
const DEFAULT_MAX_STDOUT_BYTES = 4 * 1024 * 1024;
const MAX_STDERR_BYTES = 64 * 1024;

export function limitedCommand(
  argv: string[],
  cpuSeconds: number,
  platform: string = process.platform
): string[] {
  if (platform !== "linux") {
    return argv;
  }
  return [
    "prlimit",
    `--as=${ADDRESS_SPACE_BYTES}`,
    `--cpu=${Math.max(1, Math.ceil(cpuSeconds))}`,
    `--nofile=${MAX_OPEN_FILES}`,
    "--core=0",
    "--",
    ...argv,
  ];
}

export type StdoutHandling =
  | { kind: "buffer"; maxBytes: number; stopAtLimit: boolean }
  | { kind: "stream"; onChunk: (chunk: Uint8Array) => void };

export interface RunOptions {
  deadlineEpochMs: number;
  stdout?: StdoutHandling;
}

export interface RunResult {
  exitCode: number | null;
  stderr: string;
  stdout: Uint8Array;
  stdoutTruncated: boolean;
  timedOut: boolean;
}

const killGroup = (pid: number) => {
  // A tool can exit before cleanup attempts to signal its group.
  Result.try(() => process.kill(-pid, "SIGKILL"));
};

const drain = (
  stream: ReadableStream<Uint8Array>,
  consume: (chunk: Uint8Array) => void
) =>
  Effect.acquireUseRelease(
    Effect.sync(() => stream.getReader()),
    (reader) =>
      Effect.gen(function* () {
        while (true) {
          const { done, value } = yield* Effect.promise(() => reader.read());
          if (done) {
            return;
          }
          consume(value);
        }
      }),
    (reader) => Effect.sync(() => reader.releaseLock())
  );

const readBounded = Effect.fn("readBounded")(function* (
  stream: ReadableStream<Uint8Array>,
  limit: number,
  onOverflow: () => void
) {
  const chunks: Uint8Array[] = [];
  let kept = 0;
  let truncated = false;
  yield* drain(stream, (chunk) => {
    const take = Math.min(chunk.byteLength, limit - kept);
    if (take > 0) {
      chunks.push(take === chunk.byteLength ? chunk : chunk.subarray(0, take));
      kept += take;
    }
    if (take < chunk.byteLength && !truncated) {
      truncated = true;
      onOverflow();
    }
  });
  return { bytes: Buffer.concat(chunks), truncated };
});

export const run = Effect.fn("run")(function* (
  checked: CheckedCommand,
  options: RunOptions
) {
  const argv = yield* Effect.orDie(Effect.fromResult(checked));
  const remaining = options.deadlineEpochMs - (yield* Clock.currentTimeMillis);
  if (remaining <= 0) {
    return {
      exitCode: null,
      stdout: new Uint8Array(),
      stderr: "",
      timedOut: true,
      stdoutTruncated: false,
    };
  }
  const command = limitedCommand(argv, remaining / 1000);
  const child = yield* Effect.acquireRelease(
    Effect.sync(() =>
      Bun.spawn(command, {
        detached: true,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      })
    ),
    (proc) =>
      Effect.gen(function* () {
        killGroup(proc.pid);
        yield* Effect.promise(() => proc.exited);
      })
  );
  let timedOut = false;
  const left = options.deadlineEpochMs - (yield* Clock.currentTimeMillis);
  yield* Effect.forkScoped(
    Effect.sleep(Duration.millis(Math.max(0, left))).pipe(
      Effect.andThen(
        Effect.sync(() => {
          timedOut = true;
          killGroup(child.pid);
        })
      )
    )
  );

  const stdout = options.stdout ?? {
    kind: "buffer",
    maxBytes: DEFAULT_MAX_STDOUT_BYTES,
    stopAtLimit: false,
  };
  const stdoutTask =
    stdout.kind === "stream"
      ? drain(child.stdout, stdout.onChunk).pipe(
          Effect.as({
            bytes: new Uint8Array(),
            truncated: false,
          })
        )
      : readBounded(child.stdout, stdout.maxBytes, () => {
          if (stdout.stopAtLimit) {
            killGroup(child.pid);
          }
        });
  const stderrTask = readBounded(child.stderr, MAX_STDERR_BYTES, () => {
    // Keep draining so the child never blocks on a full pipe.
  });

  const [stdoutRead, stderrRead, exitCode] = yield* Effect.all(
    [stdoutTask, stderrTask, Effect.promise(() => child.exited)],
    { concurrency: 3 }
  );
  return {
    exitCode: timedOut || child.signalCode ? null : exitCode,
    stdout: stdoutRead.bytes,
    stderr: new TextDecoder().decode(stderrRead.bytes),
    timedOut,
    stdoutTruncated: stdoutRead.truncated,
  };
}, Effect.scoped);
