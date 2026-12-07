import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { workspaceDirectories } from "../repo/workspaces.ts";

const semverPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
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

export function parseVersion(value: string): number[] {
  const match = semverPattern.exec(value);
  if (!match) {
    throw new Error(
      `Expected a three-component semantic version, received: ${value}`
    );
  }
  return match.slice(1).map(Number);
}

/** The next release: one more patch, or a new minor or major starting at 0. */
export function assertNextRelease(previous: string, next: string) {
  const [major, minor, patch] = parseVersion(previous);
  const allowed = [
    `${major}.${minor}.${patch + 1}`,
    `${major}.${minor + 1}.0`,
    `${major + 1}.0.0`,
  ];
  if (!allowed.includes(parseVersion(next).join("."))) {
    throw new Error(
      `Release version must follow ${previous} as ${allowed.join(", ")}; received ${next}.`
    );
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

export function npmLockFiles(repoRoot: string): string[] {
  return releasedPackageFiles
    .map((relative) => path.join(path.dirname(relative), "package-lock.json"))
    .filter((relative) => fs.existsSync(path.join(repoRoot, relative)))
    .sort();
}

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

export function assertLockstep(repoRoot: string, expectedVersion: string) {
  parseVersion(expectedVersion);
  const mismatches: string[] = [];
  for (const relative of releaseManifestFiles()) {
    let manifest: { version?: string };
    try {
      manifest = JSON.parse(
        fs.readFileSync(path.join(repoRoot, relative), "utf8")
      );
    } catch (error) {
      if (
        error instanceof Error &&
        "code" in error &&
        error.code === "ENOENT"
      ) {
        mismatches.push(`${relative}: missing`);
        continue;
      }
      throw error;
    }
    if (manifest.version !== expectedVersion) {
      mismatches.push(`${relative}: ${manifest.version ?? "missing"}`);
    }
  }
  for (const relative of internalPackageFiles(repoRoot)) {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(repoRoot, relative), "utf8")
    );
    if (manifest.version !== undefined) {
      mismatches.push(
        `${relative}: ${manifest.version} (internal workspaces carry no version; remove it, or add the file to releasedPackageFiles if it ships)`
      );
    }
  }
  for (const relative of npmLockFiles(repoRoot)) {
    const lockfile = JSON.parse(
      fs.readFileSync(path.join(repoRoot, relative), "utf8")
    );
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
    let contents: string;
    try {
      // A fixed list of version files inside the repository.
      // nosemgrep: javascript_pathtraversal_rule-non-literal-fs-filename
      contents = fs.readFileSync(path.join(repoRoot, relative), "utf8");
    } catch (error) {
      if (
        error instanceof Error &&
        "code" in error &&
        error.code === "ENOENT"
      ) {
        mismatches.push(`${relative}: missing`);
        continue;
      }
      throw error;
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
  if (mismatches.length > 0) {
    throw new Error(
      `Every release version source must use ${expectedVersion}:\n${mismatches.join("\n")}`
    );
  }
}

function usage() {
  throw new Error(
    "Usage: node scripts/release/release-version.ts version <version> | lockstep <version> | next <previous> <next>"
  );
}

function main() {
  const repoRoot = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../.."
  );
  const [command, first, second] = process.argv.slice(2);
  if (command === "version" && first && !second) {
    parseVersion(first);
    console.log(`${first} is a valid release version.`);
    return;
  }
  if (command === "lockstep" && first && !second) {
    assertLockstep(repoRoot, first);
    console.log(`All release version sources are lockstep at ${first}.`);
    return;
  }
  if (command === "next" && first && second) {
    assertNextRelease(first, second);
    console.log(`${second} is a next release after ${first}.`);
    return;
  }
  usage();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main();
}
