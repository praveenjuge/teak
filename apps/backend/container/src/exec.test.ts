import { Clock, Deferred, Effect, Fiber, Result } from "effect";
import {
  describe,
  expect,
  it,
} from "../../../../packages/shared/testing/effectTest";
import type { CheckedCommand, ToolCommand } from "./args";
import { ADDRESS_SPACE_BYTES, limitedCommand, run } from "./exec";

const shell = (script: string): CheckedCommand =>
  Result.succeed(["sh", "-c", script] as unknown as ToolCommand);

const deadlineIn = (ms: number) =>
  Effect.map(Clock.currentTimeMillis, (now) => now + ms);

describe("limitedCommand", () => {
  it("wraps the command in prlimit on Linux", () => {
    expect(limitedCommand(["ffmpeg", "-i", "x"], 59.2, "linux")).toEqual([
      "prlimit",
      `--as=${ADDRESS_SPACE_BYTES}`,
      "--cpu=60",
      "--nofile=64",
      "--core=0",
      "--",
      "ffmpeg",
      "-i",
      "x",
    ]);
  });
});

describe("run", () => {
  it.live("kills the whole process group at the deadline", () =>
    Effect.gen(function* () {
      const started = yield* Clock.currentTimeMillis;
      const result = yield* run(shell("sleep 30 & sleep 30"), {
        deadlineEpochMs: yield* deadlineIn(300),
      });
      expect(result.timedOut).toBe(true);
      expect(result.exitCode).toBeNull();
      expect((yield* Clock.currentTimeMillis) - started).toBeLessThan(5000);
    })
  );

  it.live(
    "interrupting a streaming request reaps the child before returning",
    () =>
      Effect.gen(function* () {
        const started = yield* Deferred.make<number>();
        const fiber = yield* Effect.forkChild(
          run(shell("echo $$; exec sleep 30"), {
            deadlineEpochMs: yield* deadlineIn(30_000),
            stdout: {
              kind: "stream",
              onChunk(chunk) {
                Deferred.doneUnsafe(
                  started,
                  Effect.succeed(Number(new TextDecoder().decode(chunk).trim()))
                );
              },
            },
          })
        );
        const pid = yield* Deferred.await(started);
        yield* Fiber.interrupt(fiber);
        expect(pid).toBeGreaterThan(0);
        expect(() => process.kill(pid, 0)).toThrow();
      })
  );

  it.live("stops an endless writer once its output is full", () =>
    Effect.gen(function* () {
      const started = yield* Clock.currentTimeMillis;
      const result = yield* run(shell("yes"), {
        deadlineEpochMs: yield* deadlineIn(10_000),
        stdout: { kind: "buffer", maxBytes: 1024, stopAtLimit: true },
      });
      expect(result.stdout.byteLength).toBe(1024);
      expect(result.stdoutTruncated).toBe(true);
      expect(result.timedOut).toBe(false);
      expect((yield* Clock.currentTimeMillis) - started).toBeLessThan(5000);
    })
  );
});
