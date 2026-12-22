#!/usr/bin/env bun
import { join, resolve } from "node:path";
import { Console, Effect, FileSystem, Result, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { runScript, ScriptFailure } from "../lib/runtime.ts";
import { checked } from "./release-cli.ts";
import {
  appleMarketingVersions,
  appleVersionSources,
  assertLockstep,
  nextRelease,
  ReleaseVersionInvalid,
  releaseManifestFiles,
  replaceAppleMarketingVersions,
} from "./release-version.ts";

const ROOT = join(import.meta.dir, "../..");

const readManifest = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ version: Schema.String }))
);
const parseJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))
);

const invalid = (message: string) => new ReleaseVersionInvalid({ message });

export const readVersion = Effect.fnUntraced(function* (manifestPath: string) {
  const fs = yield* FileSystem.FileSystem;
  return (yield* readManifest(yield* fs.readFileString(manifestPath))).version;
});

export const resolveBump = (
  current: string,
  target: string,
  opts?: { resume?: boolean }
): Result.Result<"fresh" | "resume", ReleaseVersionInvalid> => {
  if (current !== target) {
    return Result.map(nextRelease(current, target), () => "fresh" as const);
  }
  return opts?.resume
    ? Result.succeed("resume")
    : Result.fail(
        invalid(
          `Already at ${target}; pass --resume to re-run install and verification, or specify the next version.`
        )
      );
};

export const writeFileAtomically = Effect.fnUntraced(function* (
  filePath: string,
  contents: string
) {
  const fs = yield* FileSystem.FileSystem;
  const temporaryPath = `${filePath}.${process.pid}.tmp`;
  yield* fs.writeFileString(temporaryPath, contents).pipe(
    Effect.andThen(fs.rename(temporaryPath, filePath)),
    Effect.onError(() =>
      fs.remove(temporaryPath, { force: true }).pipe(Effect.ignore)
    )
  );
});

export const setManifestVersion = Effect.fnUntraced(function* (
  manifestPath: string,
  version: string
) {
  const fs = yield* FileSystem.FileSystem;
  const source = yield* fs.readFileString(manifestPath);
  const versionField = /("version"\s*:\s*)"[^"]*"/g;
  if (source.match(versionField)?.length !== 1) {
    return yield* invalid(`Expected one "version" field in ${manifestPath}.`);
  }
  const updated = source.replace(versionField, `$1"${version}"`);
  const expected = { ...(yield* parseJson(source)), version };
  if (JSON.stringify(yield* parseJson(updated)) !== JSON.stringify(expected)) {
    return yield* invalid(
      `"version" in ${manifestPath} isn't the top-level one.`
    );
  }
  yield* writeFileAtomically(manifestPath, updated);
});

export const setAppleMarketingVersion = Effect.fnUntraced(function* (
  sourcePath: string,
  version: string
) {
  const fs = yield* FileSystem.FileSystem;
  const source = yield* fs.readFileString(sourcePath);
  if (appleMarketingVersions(source).length === 0) {
    return yield* invalid(`Missing Apple MARKETING_VERSION in ${sourcePath}.`);
  }
  const updated = replaceAppleMarketingVersions(source, version);
  if (updated === source) {
    return false;
  }
  yield* writeFileAtomically(sourcePath, updated);
  return true;
});

export const updateManifestVersions = Effect.fnUntraced(function* (
  repoRoot: string,
  version: string
) {
  const updated: string[] = [];
  for (const relative of releaseManifestFiles()) {
    const absolute = join(repoRoot, relative);
    if ((yield* readVersion(absolute)) !== version) {
      yield* setManifestVersion(absolute, version);
      updated.push(relative);
    }
  }
  for (const relative of appleVersionSources) {
    if (yield* setAppleMarketingVersion(resolve(repoRoot, relative), version)) {
      updated.push(relative);
    }
  }
  return updated;
});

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
  const previous = yield* readVersion(join(ROOT, "package.json"));
  const mode = yield* checked(resolveBump(previous, version, { resume }));
  if (mode === "resume") {
    yield* Console.log(
      `Manifests already at ${version}; resuming install and verification.`
    );
  }

  const updated = yield* updateManifestVersions(ROOT, version);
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
