import path from "node:path";
import { Console, Data, Effect, FileSystem, Result, SemVer } from "effect";
import { runScript, ScriptFailure } from "../lib/runtime.ts";
import { workspaceDirectories } from "../repo/workspaces.ts";

const appleSafariManifest =
  "apps/apple/SafariExtension/Resources/manifest.json";
const mcpServerManifest = "server.json";
const claudePluginManifest = "plugins/teak/.claude-plugin/plugin.json";
// project.yml is the source of truth; Teak.xcodeproj is generated from it, so
// both carry the same MARKETING_VERSION. Build numbers come from App Store
// Connect at release time.
export const appleVersionSources = [
  "apps/apple/project.yml",
  "apps/apple/Teak.xcodeproj/project.pbxproj",
];
const appleMarketingVersionPattern = /(MARKETING_VERSION(?:: | = ))([^;\s]+)/g;

export class ReleaseVersionInvalid extends Data.TaggedError(
  "ReleaseVersionInvalid"
)<{ readonly message: string }> {}

/**
 * A release version: a stable semantic version, three components and
 * nothing more (no prerelease, no build).
 */
export const releaseVersion = (
  value: string
): Result.Result<SemVer.SemVer, ReleaseVersionInvalid> => {
  const parsed = SemVer.parse(value);
  if (
    Result.isSuccess(parsed) &&
    !SemVer.isPrerelease(parsed.success) &&
    !SemVer.hasBuild(parsed.success)
  ) {
    return Result.succeed(parsed.success);
  }
  return Result.fail(
    new ReleaseVersionInvalid({
      message: `Expected a three-component semantic version, received: ${value}`,
    })
  );
};

/** `[major, minor, patch]`; throws on anything but a release version. */
export function parseVersion(value: string): number[] {
  const version = Result.getOrThrow(releaseVersion(value));
  return [version.major, version.minor, version.patch];
}

/** The next release: one more patch, or a new minor or major starting at 0. */
export function assertNextRelease(previous: string, next: string) {
  const from = Result.getOrThrow(releaseVersion(previous));
  const to = Result.getOrThrow(releaseVersion(next));
  const allowed = [
    SemVer.bumpPatch(from),
    SemVer.bumpMinor(from),
    SemVer.bumpMajor(from),
  ];
  if (!allowed.some((version) => SemVer.equals(version, to))) {
    throw new ReleaseVersionInvalid({
      message: `Release version must follow ${previous} as ${allowed.map(SemVer.format).join(", ")}; received ${next}.`,
    });
  }
}

/**
 * The package.json files whose version ships or labels something that ships.
 * Every other workspace is internal and carries no version.
 */
export const releasedPackageFiles = [
  // The product version: tags, Android's versionName, Apple's release checks.
  "package.json",
  // teak-cli on npm.
  "apps/cli/package.json",
  // The deployed Worker's telemetry ($app_version).
  "apps/core-worker/package.json",
  // Chrome Web Store and Firefox Add-ons (WXT reads it).
  "apps/extension/package.json",
  // The Raycast Store.
  "apps/raycast/package.json",
  // The deployed web app's telemetry and sourcemap releases.
  "apps/web/package.json",
  // teak-sdk on npm.
  "packages/sdk/package.json",
];

/** Workspace package.json files that must carry no version. */
export function internalPackageFiles(repoRoot: string): string[] {
  return workspaceDirectories(repoRoot)
    .map((directory) => `${directory}/package.json`)
    .filter((relative) => !releasedPackageFiles.includes(relative))
    .sort();
}

export const npmLockFiles = Effect.fn("npmLockFiles")(function* (
  repoRoot: string
) {
  const fs = yield* FileSystem.FileSystem;
  const found: string[] = [];
  for (const relative of releasedPackageFiles) {
    const lock = path.join(path.dirname(relative), "package-lock.json");
    if (yield* fs.exists(path.join(repoRoot, lock))) {
      found.push(lock);
    }
  }
  return found.sort();
});

export function releaseManifestFiles(): string[] {
  return [
    ...releasedPackageFiles,
    appleSafariManifest,
    mcpServerManifest,
    claudePluginManifest,
  ].sort();
}

export function appleMarketingVersions(contents: string): string[] {
  return [...contents.matchAll(appleMarketingVersionPattern)].map(
    (match) => match[2]
  );
}

export function replaceAppleMarketingVersions(
  contents: string,
  version: string
): string {
  return contents.replace(
    appleMarketingVersionPattern,
    (_match: string, prefix: string) => `${prefix}${version}`
  );
}

export class LockstepBroken extends Data.TaggedError("LockstepBroken")<{
  readonly message: string;
}> {}

/** A JSON file's text, or `undefined` when it doesn't exist. */
const readIfThere = Effect.fnUntraced(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  return (yield* fs.exists(file)) ? yield* fs.readFileString(file) : undefined;
});

interface Versioned {
  packages?: Record<string, { version?: string }>;
  version?: string;
}

/** Every version source that doesn't read `expectedVersion`. */
export const lockstepMismatches = Effect.fn("lockstepMismatches")(function* (
  repoRoot: string,
  expectedVersion: string
) {
  yield* Effect.fromResult(releaseVersion(expectedVersion));
  const mismatches: string[] = [];
  const json = (text: string): Versioned => JSON.parse(text);
  for (const relative of releaseManifestFiles()) {
    const text = yield* readIfThere(path.join(repoRoot, relative));
    if (text === undefined) {
      mismatches.push(`${relative}: missing`);
      continue;
    }
    const { version } = json(text);
    if (version !== expectedVersion) {
      mismatches.push(`${relative}: ${version ?? "missing"}`);
    }
  }
  for (const relative of internalPackageFiles(repoRoot)) {
    const text = yield* readIfThere(path.join(repoRoot, relative));
    const version = text === undefined ? undefined : json(text).version;
    if (version !== undefined) {
      mismatches.push(
        `${relative}: ${version} (internal workspaces carry no version; remove it, or add the file to releasedPackageFiles if it ships)`
      );
    }
  }
  for (const relative of yield* npmLockFiles(repoRoot)) {
    const text = yield* readIfThere(path.join(repoRoot, relative));
    const lockfile = text === undefined ? {} : json(text);
    const versions = [
      ["version", lockfile.version],
      ['packages[""].version', lockfile.packages?.[""]?.version],
    ];
    for (const [field, version] of versions) {
      if (version !== expectedVersion) {
        mismatches.push(`${relative} ${field}: ${version ?? "missing"}`);
      }
    }
  }
  for (const relative of appleVersionSources) {
    // A fixed list of version files inside the repository.
    const contents = yield* readIfThere(path.join(repoRoot, relative));
    if (contents === undefined) {
      mismatches.push(`${relative}: missing`);
      continue;
    }
    const versions = appleMarketingVersions(contents);
    if (versions.length === 0) {
      mismatches.push(`${relative} MARKETING_VERSION: missing`);
    }
    for (const version of new Set(versions)) {
      if (version !== expectedVersion) {
        mismatches.push(`${relative} MARKETING_VERSION: ${version}`);
      }
    }
  }
  return mismatches;
});

/** Fails with `LockstepBroken` unless every version source is `expectedVersion`. */
export const assertLockstep = Effect.fn("assertLockstep")(function* (
  repoRoot: string,
  expectedVersion: string
) {
  const mismatches = yield* lockstepMismatches(repoRoot, expectedVersion);
  if (mismatches.length > 0) {
    return yield* new LockstepBroken({
      message: `Every release version source must use ${expectedVersion}:\n${mismatches.join("\n")}`,
    });
  }
});

const USAGE =
  "Usage: bun scripts/release/release-version.ts version <version> | lockstep <version> | next <previous> <next>";

const main = Effect.fn("releaseVersion")(function* (argv: string[]) {
  const repoRoot = path.resolve(import.meta.dir, "../..");
  const [command, first, second] = argv;
  const checked = Effect.gen(function* () {
    if (command === "version" && first && !second) {
      yield* Effect.fromResult(releaseVersion(first));
      return `${first} is a valid release version.`;
    }
    if (command === "lockstep" && first && !second) {
      yield* assertLockstep(repoRoot, first);
      return `All release version sources are lockstep at ${first}.`;
    }
    if (command === "next" && first && second) {
      yield* Effect.try({
        try: () => assertNextRelease(first, second),
        catch: (error) => error as ReleaseVersionInvalid,
      });
      return `${second} is a next release after ${first}.`;
    }
    return yield* new ReleaseVersionInvalid({ message: USAGE });
  });
  yield* Console.log(
    yield* checked.pipe(
      Effect.mapError((error) => new ScriptFailure({ message: error.message }))
    )
  );
});

if (import.meta.main) {
  runScript(main(process.argv.slice(2)));
}
