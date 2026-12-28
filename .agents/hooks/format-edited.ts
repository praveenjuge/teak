#!/usr/bin/env bun
// Claude Code PostToolUse hook (.claude/settings.json): formats the file an
// Edit or Write just changed with `bun fmt`, so the pre-commit check doesn't
// stop on formatting. Formatting only: `bun lint` reads types and takes
// seconds, so `bun run fix` and the pre-commit hook keep that. Runs before the
// agent's next step, so it never races a later edit. Never fails the tool call.
import { existsSync } from "node:fs";
import { join, relative } from "node:path";
import { Effect } from "effect";

const root = join(import.meta.dir, "../..");

const format = Effect.gen(function* () {
  const input = (yield* Effect.tryPromise(() => Bun.stdin.json())) as {
    tool_input?: { file_path?: unknown };
  } | null;
  const file = input?.tool_input?.file_path;
  const inside =
    typeof file === "string" &&
    !relative(root, file).startsWith("..") &&
    !relative(root, file).includes("node_modules");
  if (inside && existsSync(file)) {
    yield* Effect.try(() =>
      Bun.spawnSync([process.execPath, "fmt", "--no-script", file], {
        cwd: root,
        stderr: "ignore",
        stdout: "ignore",
        timeout: 15_000,
      })
    );
  }
});

// A malformed payload or a file `bun fmt` doesn't know leaves the file as it was.
await Effect.runPromise(Effect.ignore(format));
