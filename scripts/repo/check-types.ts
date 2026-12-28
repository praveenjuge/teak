#!/usr/bin/env bun
// `bun run types`: Bun's type checker over every project the workspaces'
// `typecheck` scripts name, all of them in a few seconds. It reports what tsc
// does but not Effect's own diagnostics, which `bun run typecheck` (CI) adds.
import { join } from "node:path";
import { Console, Effect, FileSystem, Schema } from "effect";
import { runCommand } from "../dev/proc.ts";
import { runScript, ScriptFailure } from "../lib/runtime.ts";
import { generate } from "./run-tasks.ts";
import { workspaceDirectories } from "./workspaces.ts";

const ROOT = join(import.meta.dir, "../..");

const Manifest = Schema.fromJsonString(
  Schema.Struct({
    scripts: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  })
);

/** The project of each `tsc` in a `typecheck` script; "." is the workspace's. */
export const typecheckProjects = (script: string): string[] =>
  script
    .split("&&")
    .filter((command) => /\btsc\b/.test(command))
    .map((command) => /\s-p\s+(\S+)/.exec(command)?.[1] ?? ".");

const projects = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const found = yield* Effect.forEach(workspaceDirectories(ROOT), (workspace) =>
    fs.readFileString(join(ROOT, workspace, "package.json")).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Manifest)),
      Effect.map(({ scripts }) =>
        typecheckProjects(scripts?.typecheck ?? "").map((project) =>
          join(workspace, project)
        )
      )
    )
  );
  return found.flat();
});

const check = Effect.fnUntraced(function* (project: string) {
  const { exitCode, stderr, stdout } = yield* runCommand(
    [process.execPath, "check", "--no-script", "-p", project],
    { cwd: ROOT, timeoutMs: 120_000 }
  );
  if (exitCode !== 0) {
    yield* Console.error(`${project}\n${stdout}${stderr}`);
  }
  return exitCode === 0;
});

const main = Effect.fn("checkTypes")(function* () {
  yield* generate();
  // Bun already uses every core for one project.
  const passed = yield* Effect.forEach(yield* projects, check);
  const failed = passed.filter((ok) => !ok).length;
  if (failed > 0) {
    return yield* new ScriptFailure({
      message: `${failed} of ${passed.length} projects have type errors.`,
    });
  }
  yield* Console.log(`No type errors in ${passed.length} projects.`);
});

if (import.meta.main) {
  runScript(main());
}
