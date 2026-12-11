import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, layer } from "@teak/effect-test";
import { Effect } from "effect";
import { ScriptServices } from "../lib/runtime.ts";
import { runCommand } from "./proc.ts";

const PROC_MODULE = join(import.meta.dir, "proc.ts");
const RUNTIME_MODULE = join(import.meta.dir, "../lib/runtime.ts");

/** Runs a script that uses runScript, SIGTERMs it once it prints "ready". */
const signalWhileRunning = (body: string) =>
  Effect.promise(async () => {
    const dir = mkdtempSync(join(tmpdir(), "proc-signal-"));
    try {
      const script = join(dir, "script.ts");
      writeFileSync(
        script,
        [
          `import { Console, Effect } from "effect";`,
          `import { runCommand } from ${JSON.stringify(PROC_MODULE)};`,
          `import { runScript } from ${JSON.stringify(RUNTIME_MODULE)};`,
          body,
        ].join("\n")
      );
      const child = Bun.spawn(["bun", script], {
        cwd: import.meta.dir,
        stdout: "pipe",
      });
      const reader = child.stdout.getReader();
      const decoder = new TextDecoder();
      let output = "";
      while (!output.includes("ready")) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        output += decoder.decode(value);
      }
      child.kill("SIGTERM");
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        output += decoder.decode(value);
      }
      await child.exited;
      return { exitCode: child.exitCode, output };
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });

const groupGone = (pgid: number): boolean => {
  try {
    process.kill(-pgid, 0);
    return false;
  } catch {
    return true;
  }
};

/** Init may take a moment to reap a killed group where it is slow. */
const eventuallyGone = (pgid: number) =>
  Effect.gen(function* () {
    for (let i = 0; i < 30 && !groupGone(pgid); i++) {
      yield* Effect.sleep("100 millis");
    }
    return groupGone(pgid);
  });

/** Whether any process's command line ends with `pattern` (null: can't tell). */
const anyProcessMatches = (pattern: string) =>
  runCommand(["pgrep", "-f", `${pattern}$`], { timeoutMs: 5000 }).pipe(
    Effect.map((probe) => {
      if (probe.exitCode === 0 || probe.exitCode === 1) {
        return probe.stdout.trim() !== "";
      }
      // Restricted sandboxes cannot list processes (pgrep exits 3).
      console.warn(
        `pgrep check skipped (exit ${probe.exitCode}); sandbox cannot list processes`
      );
      return null;
    })
  );

// The process-tree tests wait for whole process groups to end, which can
// take seconds where init is slow to reap them, as in containers.
layer(ScriptServices, { excludeTestServices: true })("runCommand", (it) => {
  it.effect("passes stdin to the child instead of argv", () =>
    Effect.gen(function* () {
      const result = yield* runCommand(["cat"], { stdin: "piped-value" });
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toBe("piped-value");
    })
  );

  it.effect("reports nonzero exits without failing", () =>
    Effect.gen(function* () {
      const result = yield* runCommand(["sh", "-c", "echo oops >&2; exit 3"]);
      expect(result.exitCode).toBe(3);
      expect(result.stderr.trim()).toBe("oops");
      expect(result.timedOut).toBe(false);
    })
  );

  it.effect("fails when the command can't start", () =>
    Effect.gen(function* () {
      const error = yield* runCommand(["teak-no-such-command"]).pipe(
        Effect.flip
      );
      expect(error._tag).toBe("PlatformError");
    })
  );

  it.effect("timeout terminates descendant processes with the tree", () =>
    Effect.gen(function* () {
      // A duration no other process on the machine is likely sleeping for,
      // so pgrep below finds only this test's sleeper.
      const sleeper = `sleep 30.${process.pid}`;
      const result = yield* runCommand(["sh", "-c", `${sleeper} & wait`], {
        timeoutMs: 500,
      });
      expect(result.timedOut).toBe(true);
      expect(result.stderr).toContain("command timed out after 500ms");
      expect(yield* eventuallyGone(result.pid)).toBe(true);
      expect(yield* anyProcessMatches(sleeper)).not.toBe(true);
    })
  );

  // A CLI may exit while a server it started still holds a port; the next
  // command must not find that server running.
  it.effect("a normal exit stops descendants the command left running", () =>
    Effect.gen(function* () {
      const result = yield* runCommand([
        "sh",
        "-c",
        "sleep 31 > /dev/null 2>&1 & echo started",
      ]);
      expect(result.exitCode).toBe(0);
      expect(result.stdout.trim()).toBe("started");
      expect(yield* eventuallyGone(result.pid)).toBe(true);
    })
  );

  it.effect(
    "a descendant holding the output pipe does not delay a normal exit",
    () =>
      Effect.gen(function* () {
        const started = Date.now();
        const result = yield* runCommand(
          ["sh", "-c", "sleep 33 & echo started"],
          {
            timeoutMs: 20_000,
          }
        );
        expect(result.timedOut).toBe(false);
        expect(result.exitCode).toBe(0);
        expect(result.stdout.trim()).toBe("started");
        expect(Date.now() - started).toBeLessThan(10_000);
        expect(yield* eventuallyGone(result.pid)).toBe(true);
      })
  );

  it.effect("a normal exit kills descendants that ignore SIGTERM", () =>
    Effect.gen(function* () {
      const result = yield* runCommand(
        ["sh", "-c", "(trap '' TERM; exec sleep 32) > /dev/null 2>&1 & exit 0"],
        // The escalation is what's under test, not the default grace's length.
        { exitGraceMs: 200 }
      );
      expect(result.exitCode).toBe(0);
      expect(yield* eventuallyGone(result.pid)).toBe(true);
    })
  );

  it.effect("children see environment changes made after startup", () =>
    Effect.gen(function* () {
      const tmp = process.env.TMPDIR;
      const home = process.env.HOME;
      process.env.TMPDIR = "/set-at-runtime";
      delete process.env.HOME;
      const result = yield* runCommand([
        "sh",
        "-c",
        'echo "$TMPDIR"; test -n "$HOME" || echo removed',
      ]).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            if (tmp === undefined) {
              delete process.env.TMPDIR;
            } else {
              process.env.TMPDIR = tmp;
            }
            process.env.HOME = home;
          })
        )
      );
      expect(result.stdout.trim().split("\n")).toEqual([
        "/set-at-runtime",
        "removed",
      ]);
    })
  );

  it.effect(
    "a child runs with the environment it is given, not this process's",
    () =>
      Effect.gen(function* () {
        const result = yield* runCommand(
          [
            "sh",
            "-c",
            'echo "$TEAK_PROC_ONLY"; test -n "$HOME" || echo "no home"',
          ],
          { env: { PATH: process.env.PATH, TEAK_PROC_ONLY: "given" } }
        );
        expect(result.stdout.trim().split("\n")).toEqual(["given", "no home"]);
      })
  );

  it.effect(
    "a signal mid-command runs the script's finalizers and stops the command",
    () =>
      Effect.gen(function* () {
        const sleeper = `sleep 34.${process.pid}`;
        const ended = yield* signalWhileRunning(`
runScript(Effect.gen(function* () {
  yield* Effect.addFinalizer(() =>
    Effect.sleep("300 millis").pipe(Effect.andThen(Console.log("cleaned up")))
  );
  yield* Effect.forkScoped(runCommand(["sh", "-c", "${sleeper}"]));
  yield* Effect.sleep("300 millis");
  yield* Console.log("ready");
  yield* Effect.never;
}).pipe(Effect.scoped));
`);
        expect(ended.output).toContain("cleaned up");
        expect(ended.exitCode).toBe(130);
        expect(yield* anyProcessMatches(sleeper)).not.toBe(true);
      }),
    15_000
  );

  it.effect(
    "without finalizers of its own, a script still ends by the signal",
    () =>
      Effect.gen(function* () {
        const ended = yield* signalWhileRunning(`
runScript(Effect.gen(function* () {
  const running = Effect.all(
    [runCommand(["sleep", "35"]), runCommand(["sleep", "36"])],
    { concurrency: 2 }
  );
  yield* Effect.forkScoped(Effect.sleep("300 millis").pipe(Effect.andThen(Console.log("ready"))));
  yield* running;
  yield* Console.log("kept running");
}).pipe(Effect.scoped));
`);
        expect(ended.exitCode).toBe(130);
        expect(ended.output).not.toContain("kept running");
      }),
    15_000
  );
});
