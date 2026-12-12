import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import type { ToolCommand } from "./args";
import { ADDRESS_SPACE_BYTES, limitedCommand, run } from "./exec";

const shell = (script: string) =>
  ["sh", "-c", script] as unknown as ToolCommand;

describe("limitedCommand", () => {
  test("wraps the command in prlimit on Linux", () => {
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
  test("kills the whole process group at the deadline", async () => {
    const started = Date.now();
    const result = await Effect.runPromise(
      run(shell("sleep 30 & sleep 30"), {
        deadlineEpochMs: Date.now() + 300,
      })
    );
    expect(result.timedOut).toBe(true);
    expect(result.exitCode).toBeNull();
    expect(Date.now() - started).toBeLessThan(5000);
  });

  test("interrupting a streaming request reaps the child before returning", async () => {
    const abort = new AbortController();
    let pid = 0;
    const exit = await Effect.runPromiseExit(
      run(shell("echo $$; exec sleep 30"), {
        deadlineEpochMs: Date.now() + 30_000,
        stdout: {
          kind: "stream",
          onChunk(chunk) {
            pid = Number(new TextDecoder().decode(chunk).trim());
            abort.abort();
          },
        },
      }),
      { signal: abort.signal }
    );
    expect(exit._tag).toBe("Failure");
    expect(pid).toBeGreaterThan(0);
    expect(() => process.kill(pid, 0)).toThrow();
  });

  test("stops an endless writer once its output is full", async () => {
    const started = Date.now();
    const result = await Effect.runPromise(
      run(shell("yes"), {
        deadlineEpochMs: Date.now() + 10_000,
        stdout: { kind: "buffer", maxBytes: 1024, stopAtLimit: true },
      })
    );
    expect(result.stdout.byteLength).toBe(1024);
    expect(result.stdoutTruncated).toBe(true);
    expect(result.timedOut).toBe(false);
    expect(Date.now() - started).toBeLessThan(5000);
  });
});
