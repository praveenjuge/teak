/**
 * Postinstall: write the git-ignored generated files (Worker types, the
 * extension's theme and manifest strings) so editors and
 * direct `tsc` or `bun test` runs find them. Turbo's `generate` task writes
 * them again before every typecheck, lint and test. A failure only warns: a
 * filtered install may lack the tools, and the Turbo task reports it later.
 */
import { join } from "node:path";
import { Console, Effect, FileSystem } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { runScript } from "../lib/runtime.ts";

const ROOT = join(import.meta.dir, "../..");
const TURBO = join(ROOT, "node_modules/.bin/turbo");

const main = Effect.fn("postinstallGenerate")(function* () {
  const fs = yield* FileSystem.FileSystem;
  if (!(yield* fs.exists(TURBO))) {
    return;
  }
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const exitCode = yield* spawner
    .exitCode(
      ChildProcess.make(
        TURBO,
        ["run", "generate", "--output-logs=errors-only", "--ui=stream"],
        { cwd: ROOT, stdout: "inherit", stderr: "inherit" }
      )
    )
    .pipe(Effect.orElseSucceed(() => 1));
  if (exitCode !== 0) {
    yield* Console.warn(
      "warning: couldn't write generated files; run `bun run generate`."
    );
  }
});

if (import.meta.main) {
  runScript(main());
}
