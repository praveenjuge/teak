/**
 * Postinstall: writes the git-ignored generated files so editors and direct
 * `tsc` or `bun test` runs find them. A failure only warns: a filtered install
 * may lack the tools, and `typecheck`, `test` and `build` write them again and
 * report it.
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
