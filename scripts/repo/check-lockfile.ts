/**
 * Pre-commit guard: reject a bun.lock that doesn't match the manifests being
 * committed.
 *
 * - The check runs against the staged snapshot (index), not the working
 *   tree, so a staged manifest with an unstaged lockfile update is caught.
 * - bun.lock layout is Bun-version-specific, so the check refuses to run
 *   under a Bun other than the `packageManager` pin CI uses.
 */
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Data, Effect, FileSystem } from "effect";
import { runCommand } from "../dev/proc.ts";
import { runScript, ScriptFailure } from "../lib/runtime.ts";

const ROOT = join(import.meta.dir, "../..");
// Patches are part of the install: `patchedDependencies` names them.
const SNAPSHOT_FILE_RE =
  /(^|\/)package\.json$|^bun\.lock$|^bunfig\.toml$|^patches\/.+\.patch$/;
export const FROZEN_CHECK = ["install", "--frozen-lockfile", "--lockfile-only"];

export const pinnedBunVersion = (packageJson: string): string | undefined =>
  /^bun@(.+)$/.exec(JSON.parse(packageJson).packageManager ?? "")?.[1];

export const isSnapshotFile = (path: string): boolean =>
  SNAPSHOT_FILE_RE.test(path);

export class GitFailed extends Data.TaggedError("GitFailed")<{
  readonly message: string;
}> {}

const git = Effect.fnUntraced(function* (args: string[]) {
  const result = yield* runCommand(["git", ...args], {
    cwd: ROOT,
    timeoutMs: 60_000,
  });
  if (result.exitCode !== 0) {
    return yield* new GitFailed({
      message: `git ${args.join(" ")} failed: ${result.stderr}`,
    });
  }
  return result.stdout;
});

/** Writes the staged (index) copy of every install input under `dir`. */
export const writeStagedSnapshot = Effect.fn("writeStagedSnapshot")(function* (
  dir: string
) {
  const fs = yield* FileSystem.FileSystem;
  const files = (yield* git(["ls-files", "--cached"]))
    .split("\n")
    .filter(isSnapshotFile);
  for (const file of files) {
    yield* fs.makeDirectory(join(dir, dirname(file)), { recursive: true });
    yield* fs.writeFileString(
      join(dir, file),
      yield* git(["show", `:${file}`])
    );
  }
});

export interface FrozenCheckResult {
  ok: boolean;
  output: string;
}

export const runFrozenCheck = Effect.fn("runFrozenCheck")(function* (
  dir: string
) {
  const result = yield* runCommand([process.execPath, ...FROZEN_CHECK], {
    cwd: dir,
    timeoutMs: 300_000,
  });
  return {
    ok: result.exitCode === 0,
    output: `${result.stdout}${result.stderr}`.trim(),
  } satisfies FrozenCheckResult;
});

/** A scoped temporary copy of the staged install inputs. */
export const stagedSnapshot = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const dir = yield* fs.makeTempDirectoryScoped({
    directory: tmpdir(),
    prefix: "teak-lockfile-",
  });
  yield* writeStagedSnapshot(dir);
  return dir;
});

const main = Effect.fn("checkLockfile")(function* () {
  const pinned = pinnedBunVersion(yield* git(["show", ":package.json"]));
  if (pinned && pinned !== Bun.version) {
    return yield* new ScriptFailure({
      message:
        `bun.lock check needs Bun ${pinned} (package.json packageManager), found ${Bun.version}. ` +
        "Lockfile layout differs between Bun versions; install the pinned Bun and retry.",
    });
  }
  const result = yield* runFrozenCheck(yield* stagedSnapshot);
  if (!result.ok) {
    return yield* new ScriptFailure({
      message:
        `Staged bun.lock is out of sync with the staged package.json files.\n${result.output}\n` +
        "Run `bun install` at the repo root and stage bun.lock.",
    });
  }
}, Effect.scoped);

if (import.meta.main) {
  runScript(main());
}
