#!/usr/bin/env bun
// Claude Code PostToolUse hook: formats the file an Edit or Write just changed,
// so the pre-commit check doesn't stop on formatting. `bun lint` takes seconds,
// so the pre-commit hook keeps that. Never fails the tool call.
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
