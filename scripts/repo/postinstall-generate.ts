/**
 * Postinstall: write the git-ignored generated files (Worker types, the public
 * API's types, the extension's theme and manifest strings) so editors and
 * direct `tsc` or `bun test` runs find them. Turbo's `generate` task writes
 * them again before every typecheck, lint and test. A failure only warns: a
 * filtered install may lack the tools, and the Turbo task reports it later.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "../..");
const TURBO = join(ROOT, "node_modules/.bin/turbo");

if (existsSync(TURBO)) {
  const result = Bun.spawnSync(
    [TURBO, "run", "generate", "--output-logs=errors-only", "--ui=stream"],
    { cwd: ROOT, stdout: "inherit", stderr: "inherit" }
  );
  if (result.exitCode !== 0) {
    console.warn(
      "warning: couldn't write generated files; run `bun run generate`."
    );
  }
}
