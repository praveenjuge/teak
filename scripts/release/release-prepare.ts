#!/usr/bin/env bun
import { readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Console, Effect, FileSystem } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { runScript, ScriptFailure } from "../lib/runtime.ts";
import {
  appleMarketingVersions,
  appleVersionSources,
  assertLockstep,
  assertNextRelease,
  releaseManifestFiles,
  replaceAppleMarketingVersions,
} from "./release-version.ts";

const ROOT = join(import.meta.dir, "../..");

export const readVersion = (manifestPath: string): string =>
  JSON.parse(readFileSync(manifestPath, "utf-8")).version;

export const resolveBump = (
  current: string,
  target: string,
  opts?: { resume?: boolean }
): "fresh" | "resume" => {
  if (current === target) {
    if (!opts?.resume) {
      throw new Error(
        `Already at ${target}; pass --resume to re-run install and verification, or specify the next version.`
      );
    }
    return "resume";
  }
  assertNextRelease(current, target);
  return "fresh";
};

export const writeFileAtomically = (
  filePath: string,
  contents: string
): void => {
  const temporaryPath = `${filePath}.${process.pid}.tmp`;
  try {
    writeFileSync(temporaryPath, contents);
    renameSync(temporaryPath, filePath);
  } catch (error) {
    try {
      unlinkSync(temporaryPath);
    } catch (cleanupError) {
      if (
        !(
          cleanupError instanceof Error &&
          "code" in cleanupError &&
          cleanupError.code === "ENOENT"
        )
      ) {
        throw new AggregateError(
          [error, cleanupError],
          `Failed to write ${filePath} atomically and remove ${temporaryPath}.`
        );
      }
    }
    throw error;
  }
};

export const setManifestVersion = (
  manifestPath: string,
  version: string
): void => {
  // Replace only the value, so the file keeps the formatter's layout.
  const source = readFileSync(manifestPath, "utf-8");
  const versionField = /("version"\s*:\s*)"[^"]*"/g;
  if (source.match(versionField)?.length !== 1) {
    throw new Error(`Expected one "version" field in ${manifestPath}.`);
  }
  const updated = source.replace(versionField, `$1"${version}"`);
  const expected = { ...JSON.parse(source), version };
  if (JSON.stringify(JSON.parse(updated)) !== JSON.stringify(expected)) {
    throw new Error(`"version" in ${manifestPath} isn't the top-level one.`);
  }
  writeFileAtomically(manifestPath, updated);
};

export const setAppleMarketingVersion = (
  sourcePath: string,
  version: string
): boolean => {
  const source = readFileSync(sourcePath, "utf-8");
  if (appleMarketingVersions(source).length === 0) {
    throw new Error(`Missing Apple MARKETING_VERSION in ${sourcePath}.`);
  }
  const updated = replaceAppleMarketingVersions(source, version);
  if (updated === source) {
    return false;
  }
  writeFileAtomically(sourcePath, updated);
  return true;
};

export const updateManifestVersions = (
  repoRoot: string,
  version: string
): string[] => {
  const updated: string[] = [];
  for (const relative of releaseManifestFiles()) {
    const absolute = join(repoRoot, relative);
    if (readVersion(absolute) !== version) {
      setManifestVersion(absolute, version);
      updated.push(relative);
    }
  }
  for (const relative of appleVersionSources) {
    if (setAppleMarketingVersion(resolve(repoRoot, relative), version)) {
      updated.push(relative);
    }
  }
  return updated;
};

/** Runs `command` in `cwd` with the terminal attached; fails unless it exits 0. */
const run = Effect.fn("run")(function* (command: string[], cwd: string) {
  const [executable, ...args] = command;
  yield* Console.log(`$ (in ${cwd}) ${command.join(" ")}`);
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const code = yield* spawner.exitCode(
    ChildProcess.make(executable, args, {
      cwd,
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    })
  );
  if (code !== 0) {
    return yield* new ScriptFailure({
      message: `Command failed: ${command.join(" ")}`,
    });
  }
});

const USAGE = "Usage: bun run release:prepare <version> [--resume]";

const main = Effect.fn("releasePrepare")(function* (args: string[]) {
  const fs = yield* FileSystem.FileSystem;
  const version = args.find((arg) => !arg.startsWith("--"));
  const resume = args.includes("--resume");
  if (!version) {
    return yield* new ScriptFailure({ message: USAGE });
  }
  const previous = readVersion(join(ROOT, "package.json"));
  const mode = yield* Effect.try({
    try: () => resolveBump(previous, version, { resume }),
    catch: (error) =>
      new ScriptFailure({
        message: error instanceof Error ? error.message : String(error),
      }),
  });
  if (mode === "resume") {
    yield* Console.log(
      `Manifests already at ${version}; resuming install and verification.`
    );
  }

  const updated = updateManifestVersions(ROOT, version);
  yield* Console.log(
    updated.length > 0
      ? `Updated ${updated.length} release version sources to ${version}.`
      : `All release version sources are already at ${version}.`
  );

  yield* run(["bun", "install"], ROOT);
  if (yield* fs.exists(join(ROOT, "apps/raycast/package-lock.json"))) {
    yield* run(
      [
        "npm",
        "install",
        "--package-lock-only",
        "--ignore-scripts",
        "--workspaces=false",
      ],
      join(ROOT, "apps/raycast")
    );
  }

  yield* run(["bun", "install", "--frozen-lockfile"], ROOT);
  yield* assertLockstep(ROOT, version).pipe(
    Effect.mapError((error) => new ScriptFailure({ message: error.message }))
  );
  yield* Console.log(
    `Lockstep verified at ${version}. Review the diff, then commit the release version sources and lockfiles together.`
  );
});

if (import.meta.main) {
  runScript(main(process.argv.slice(2)));
}
