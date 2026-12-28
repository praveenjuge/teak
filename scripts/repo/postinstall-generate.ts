/**
 * Postinstall: write the git-ignored generated files (Worker types, the
 * extension's theme and manifest strings) so editors and
 * direct `tsc` or `bun test` runs find them. `bun run typecheck`, `test` and
 * `build` write them again first. A failure only warns: a filtered install may
 * lack the tools, and those commands report it later.
 */
import { Console, Effect } from "effect";
import { runScript } from "../lib/runtime.ts";
import { generate } from "./run-tasks.ts";

if (import.meta.main) {
  runScript(
    generate().pipe(
      Effect.catch(() =>
        Console.warn(
          "warning: couldn't write generated files; run `bun run generate`."
        )
      )
    )
  );
}
