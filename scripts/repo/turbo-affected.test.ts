import { dirname, join, relative } from "node:path";
import { expect, layer, test } from "@teak/effect-test";
import { Effect, FileSystem, Glob, Schema } from "effect";
import { ScriptServices } from "../lib/runtime.ts";
import { decodedWith, readJsonc } from "./files.ts";

const ROOT = join(import.meta.dir, "../..");

// `bun run verify` and the pre-commit hook select tasks by their inputs
// (futureFlags.affectedUsingTaskInputs). An input glob Turbo can't read, such
// as one with parentheses, silently selects every task instead.
test("Turbo can tell which tasks a change affects", () => {
  const result = Bun.spawnSync(
    [
      join(ROOT, "node_modules/.bin/turbo"),
      "run",
      "typecheck",
      "lint",
      "test",
      "build",
      "--affected",
      "--dry=json",
    ],
    {
      cwd: ROOT,
      env: { ...process.env, TURBO_SCM_BASE: "HEAD", TURBO_UI: "false" },
    }
  );
  expect(result.exitCode).toBe(0);
  const warnings = result.stderr.toString();
  expect(warnings).not.toContain("unable to project task affectedness");
  expect(warnings).not.toContain("could not determine changed files");
});

const SCRIPTS = join(ROOT, "scripts");
const APP_IMPORT = /(?:from |import\()"((?:\.\.\/)+apps\/[^"]+)"/g;
const OUTSIDE_IMPORT =
  /(?:from |import\()"((?:\.\.\/)+(?:apps|packages)\/[^"]+)"/g;

const TaskInputs = Schema.Struct({ inputs: Schema.Array(Schema.String) });
const ScriptsTurbo = Schema.Struct({
  tasks: Schema.Struct({ test: TaskInputs, typecheck: TaskInputs }),
});
const ScriptsTsconfig = Schema.Struct({
  exclude: Schema.Array(Schema.String),
});

/** The repo-relative globs among a task's inputs. */
const rootGlobs = (inputs: readonly string[]) =>
  inputs
    .filter((input) => input.startsWith("$TURBO_ROOT$/"))
    .map((input) => Glob.make(input.slice("$TURBO_ROOT$/".length)));

/**
 * The `../apps` or `../packages` imports in scripts/ files (`files`, relative
 * to scripts/) that no input glob covers, as `file → target`.
 */
const uncoveredImports = Effect.fnUntraced(function* (
  files: readonly string[],
  globs: readonly Glob.Glob[],
  pattern: RegExp,
  options: { skipTypeImports: boolean }
) {
  const fs = yield* FileSystem.FileSystem;
  const uncovered: string[] = [];
  for (const file of files) {
    const source = yield* fs.readFileString(join(SCRIPTS, file));
    for (const line of source.split("\n")) {
      if (
        options.skipTypeImports &&
        line.trimStart().startsWith("import type")
      ) {
        continue;
      }
      for (const [, specifier] of line.matchAll(pattern)) {
        const target = relative(ROOT, join(SCRIPTS, dirname(file), specifier));
        const candidates = [target, `${target}.ts`, `${target}.tsx`];
        if (
          !globs.some((glob) => candidates.some((c) => Glob.match(glob, c)))
        ) {
          uncovered.push(`${file} → ${target}`);
        }
      }
    }
  }
  return uncovered;
});

const scriptFiles = FileSystem.FileSystem.pipe(
  Effect.flatMap((fs) =>
    fs.glob(["**/*.ts", "!**/node_modules/**"], { root: SCRIPTS })
  )
);

layer(ScriptServices, { excludeTestServices: true })((it) => {
  // The scripts typecheck reads other apps' source, which are not workspace
  // dependencies, so a change there only reruns it if its inputs name that
  // source.
  it.effect(
    "the scripts typecheck reruns when an app file it imports changes",
    () =>
      Effect.gen(function* () {
        const tsconfig = yield* decodedWith(ScriptsTsconfig)(readJsonc)(
          join(SCRIPTS, "tsconfig.json")
        );
        const turbo = yield* decodedWith(ScriptsTurbo)(readJsonc)(
          join(SCRIPTS, "turbo.json")
        );
        const excluded = new Set(tsconfig.exclude);
        const files = (yield* scriptFiles).filter(
          (file) => !excluded.has(file)
        );
        expect(
          yield* uncoveredImports(
            files,
            rootGlobs(turbo.tasks.typecheck.inputs),
            APP_IMPORT,
            { skipTypeImports: false }
          )
        ).toEqual([]);
      })
  );

  // The scripts unit tests (everything but repo/, which test:repo runs with
  // the whole repo as input) list the files outside scripts/ they read as
  // inputs, so a commit elsewhere replays them from the cache. An import of
  // another workspace's source that the inputs miss would replay a stale pass.
  it.effect(
    "the scripts unit tests rerun when a file they import changes",
    () =>
      Effect.gen(function* () {
        const turbo = yield* decodedWith(ScriptsTurbo)(readJsonc)(
          join(SCRIPTS, "turbo.json")
        );
        const files = (yield* scriptFiles).filter(
          (file) => !file.startsWith("repo/")
        );
        expect(
          yield* uncoveredImports(
            files,
            rootGlobs(turbo.tasks.test.inputs),
            OUTSIDE_IMPORT,
            { skipTypeImports: true }
          )
        ).toEqual([]);
      })
  );
});
