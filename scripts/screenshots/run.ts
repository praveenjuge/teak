import path from "node:path";
import { Effect } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { runScript, ScriptFailure } from "../lib/runtime.ts";

/**
 * One entry for every target ("Screenshots" in .agents/runbooks/releases.md):
 *
 *   bun run screenshots seed [--apply | --refresh] [--docs]   (bun run seed showcase …)
 *   bun run screenshots store capture|render|publish …
 *   bun run screenshots docs capture|render|apps-page …
 *   bun run screenshots tour record
 */
const STEPS: Record<string, Record<string, string[]>> = {
  seed: { "": ["bun", "../seed/seed.ts", "showcase"] },
  store: {
    capture: ["bun", "store/capture.ts"],
    render: ["bun", "store/render.ts"],
    publish: ["bash", "store/publish-apple.sh"],
  },
  docs: {
    capture: ["bun", "docs/capture.ts"],
    render: ["bun", "docs/render.ts"],
    "apps-page": ["bun", "docs/apps-page.ts"],
  },
  tour: { record: ["bun", "tour/record.ts"] },
};

const USAGE =
  "Usage: bun run screenshots seed [--apply|--refresh] [--docs]\n" +
  "       bun run screenshots store capture|render|publish …\n" +
  "       bun run screenshots docs capture|render|apps-page …\n" +
  "       bun run screenshots tour record";

const main = Effect.fn("screenshots")(function* (argv: string[]) {
  const [target = "", ...rest] = argv;
  const step = target === "seed" ? "" : (rest.shift() ?? "");
  const command = STEPS[target]?.[step];
  if (!command) {
    return yield* new ScriptFailure({ message: USAGE, code: 2 });
  }
  const [tool = "", file = "", ...fixed] = command;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return yield* spawner.exitCode(
    ChildProcess.make(
      tool,
      [path.join(import.meta.dir, file), ...fixed, ...rest],
      {
        stdin: "inherit",
        stdout: "inherit",
        stderr: "inherit",
      }
    )
  );
});

runScript(main(process.argv.slice(2)));
