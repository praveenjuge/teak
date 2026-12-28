// Two ways for a test to run `teak`. `teakHere` runs a command inside the test
// process, which takes a few milliseconds; use it for what a command asks,
// prints and answers. `startTeak` starts the CLI as people install it, about
// 0.1 s each time; use it for what needs a process: stdin, signals, a time
// zone, prompts, and two commands at once.
import { renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type BuildConfig, build, env, file, hash, spawn, write } from "bun";
import { Effect } from "effect";
import { runTeak } from "../index";

export interface Run {
  readonly code: number;
  readonly stderr: string;
  readonly stdout: string;
}

interface Where {
  readonly cwd: string;
  readonly env: Record<string, string>;
}

const setEnv = (name: string, value: string | undefined) => {
  if (value === undefined) {
    delete process.env[name];
  } else {
    process.env[name] = value;
  }
};

/** Collects what is written to `stream`, which then isn't a terminal. */
const capture = (stream: NodeJS.WriteStream) => {
  const { isTTY, write } = stream;
  const chunks: Uint8Array[] = [];
  stream.isTTY = false;
  stream.write = ((chunk: string | Uint8Array) => {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
    return true;
  }) as typeof stream.write;
  return {
    stop: () => {
      stream.isTTY = isTTY;
      stream.write = write;
    },
    text: () => Buffer.concat(chunks).toString("utf8"),
  };
};

let running = false;

export const teakHere = (where: Where, args: readonly string[]) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      if (running) {
        throw new Error("teakHere runs one command at a time; use startTeak");
      }
      running = true;
      const cwd = process.cwd();
      const { argv } = process;
      const { isTTY } = process.stdin;
      const before = Object.keys(where.env).map(
        (name) => [name, process.env[name]] as const
      );
      for (const [name, value] of Object.entries(where.env)) {
        setEnv(name, value);
      }
      process.chdir(where.cwd);
      process.argv = [...argv.slice(0, 2), ...args];
      process.stdin.isTTY = false;
      process.exitCode = 0;
      const stdout = capture(process.stdout);
      const stderr = capture(process.stderr);
      return {
        restore: () => {
          stdout.stop();
          stderr.stop();
          // A command that failed as it should doesn't fail the test run.
          process.exitCode = 0;
          process.stdin.isTTY = isTTY;
          process.argv = argv;
          process.chdir(cwd);
          for (const [name, value] of before) {
            setEnv(name, value);
          }
          running = false;
        },
        stderr,
        stdout,
      };
    }),
    ({ stderr, stdout }) =>
      Effect.map(runTeak(args), (code): Run => ({
        code,
        stderr: stderr.text(),
        stdout: stdout.text(),
      })),
    ({ restore }) => Effect.sync(restore)
  );

const root = join(import.meta.dir, "../..");
const builtIn = join(tmpdir(), `teak-cli-built-${hash(root).toString(36)}`);

const place = Effect.fnUntraced(function* (name: string, contents: Blob) {
  const path = join(builtIn, name);
  const partial = `${path}.${process.pid}`;
  yield* Effect.promise(() => write(partial, contents));
  yield* Effect.sync(() => renameSync(partial, path));
  return path;
});

const bundle = (entry: string, options: Partial<BuildConfig>) =>
  Effect.promise(() =>
    build({
      ...options,
      entrypoints: [join(root, entry)],
      format: "esm",
      target: "node",
    })
  ).pipe(Effect.map(({ outputs }) => outputs[0] as Blob));

/**
 * The CLI built as it's published, once for each test process. They share a
 * folder, so each file is put in place whole.
 */
const built = Effect.runSync(
  Effect.cached(
    Effect.gen(function* () {
      const [cli, bin] = yield* Effect.all([
        bundle("src/index.ts", { minify: { keepNames: true } }),
        bundle("src/bin.ts", { external: ["./cli.js"] }),
      ]);
      // The CLI reads its version from the package.json above its own folder.
      yield* place("package.json", file(join(root, "package.json")));
      yield* place("dist/cli.js", cli);
      return yield* place("dist/index.js", bin);
    })
  )
);

/** A `teak` process, its output still to be read. */
export const spawnTeak = (where: Where, args: readonly string[]) =>
  Effect.map(built, (teak) =>
    spawn([process.execPath, "--no-env-file", teak, ...args], {
      cwd: where.cwd,
      env: { ...env, ...where.env },
      stderr: "pipe",
      stdin: "pipe",
      stdout: "pipe",
      timeout: 15_000,
    })
  );

/**
 * Starts `teak` and waits for it. It gets `input` on stdin, which then closes
 * unless `keepOpen`; with no input, stdin is empty.
 */
export const startTeak = Effect.fnUntraced(function* (
  where: Where & { readonly input?: string; readonly keepOpen?: boolean },
  args: readonly string[]
) {
  const child = yield* spawnTeak(where, args);
  if (where.input) {
    child.stdin.write(where.input);
  }
  if (!where.keepOpen) {
    child.stdin.end();
  }
  const [code, stdout, stderr] = yield* Effect.all(
    [
      Effect.promise(() => child.exited),
      Effect.promise(() => new Response(child.stdout).text()),
      Effect.promise(() => new Response(child.stderr).text()),
    ],
    { concurrency: "unbounded" }
  );
  if (where.keepOpen) {
    child.stdin.end();
  }
  const run: Run = { code, stderr, stdout };
  return run;
});
