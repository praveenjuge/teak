/**
 * Which workspaces a change reaches: those holding a changed file, those that
 * depend on them, and those that read a changed file from outside their own
 * folder. `bun run verify` checks only these (scripts/repo/run-tasks.ts).
 */
import { join } from "node:path";
import { Data, Effect, FileSystem, Schema } from "effect";
import { runCommand } from "../dev/proc.ts";
import { workspaceDirectories } from "./workspaces.ts";

export interface Workspace {
  /** The workspaces its package.json names, by folder. */
  readonly dependsOn: readonly string[];
  readonly dir: string;
  readonly name: string;
  readonly scripts: Readonly<Record<string, string>>;
}

const Names = Schema.optional(Schema.Record(Schema.String, Schema.String));
const Manifest = Schema.fromJsonString(
  Schema.Struct({
    name: Schema.String,
    scripts: Names,
    dependencies: Names,
    devDependencies: Names,
  })
);

export const readWorkspaces = Effect.fn("readWorkspaces")(function* (
  root: string
) {
  const fs = yield* FileSystem.FileSystem;
  const manifests = yield* Effect.forEach(workspaceDirectories(root), (dir) =>
    fs.readFileString(join(root, dir, "package.json")).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Manifest)),
      Effect.map((manifest) => ({ dir, manifest }))
    )
  );
  const byName = new Map(
    manifests.map(({ dir, manifest }) => [manifest.name, dir])
  );
  return manifests.map(({ dir, manifest }): Workspace => ({
    // By name, whatever the range: the root `overrides` gives Raycast the
    // workspace's teak-sdk though its manifest pins a published one.
    dependsOn: Object.keys({
      ...manifest.dependencies,
      ...manifest.devDependencies,
    }).flatMap((name) => byName.get(name) ?? []),
    dir,
    name: manifest.name,
    scripts: manifest.scripts ?? {},
  }));
});

/**
 * The files each workspace's checks read outside its own folder and the
 * workspaces it depends on: a path, or a folder with everything in it.
 * affected.test.ts finds the imports and paths this misses.
 */
export const READS: Readonly<Record<string, readonly string[]>> = {
  "apps/backend": ["plugins/teak/skills"],
  "apps/docs": [".agents/skills"],
  "apps/extension": [
    "apps/web/src/styles/reset.css",
    "apps/web/src/styles/theme.css",
    "scripts/repo/extension-locales.ts",
    "scripts/repo/extension-theme.ts",
    "scripts/repo/generated-copies.ts",
  ],
  "apps/web": ["apps/docs/public", "scripts/lib"],
  "packages/api": [
    "apps/android/core/model/src/main/kotlin/com/praveenjuge/teak/core/model/V1Wire.kt",
    "apps/apple/Packages/TeakKit/Sources/TeakCore/Backend/V1.swift",
    "apps/apple/Packages/TeakKit/Sources/TeakCore/Backend/V1Wire.swift",
  ],
  "packages/sdk": [
    "apps/backend/migrations",
    "apps/backend/src",
    "apps/backend/wrangler.jsonc",
  ],
  e2e: [
    ".agents/skills",
    "apps/cli/src",
    "apps/backend/src/email",
    "apps/extension",
    "apps/web/src/components/text-editor",
    "packages/shared",
  ],
  // Its tests cover the workflows, the native apps' scripts and the tools that
  // read the other workspaces.
  scripts: [
    ".agents/skills",
    ".github/workflows",
    "apps/android",
    "apps/apple",
    "apps/cli/package.json",
    "apps/cli/src",
    "apps/backend",
    "apps/docs/components",
    "apps/docs/content",
    "apps/docs/public",
    "apps/extension/package.json",
    "apps/extension/store-listing",
    "apps/raycast",
    "apps/web/package.json",
    "apps/web/src",
    "plugins",
  ],
};

/**
 * Files outside every workspace that only their readers above and the repo
 * checks, which always run, look at. Any other (package.json, bun.lock,
 * bunfig.toml, tsconfig.effect.json, a new one) reaches every workspace.
 */
const READ_ONLY_BY_READERS = [
  /^\.(?:agents|claude|claude-plugin|githooks|github)\//,
  /^apps\/(?:android|apple)\//,
  /^plugins\//,
  /^[^/]+\.md$/,
  /^(?:\.git-blame-ignore-revs|\.gitignore|\.mcp\.json|LICENSE|server\.json|skills-lock\.json)$/,
];

const isUnder = (path: string, folder: string): boolean =>
  path === folder || path.startsWith(`${folder}/`);

/** The folders of the workspaces to check, in the order they were given. */
export const affectedWorkspaces = (
  changed: readonly string[],
  workspaces: readonly Workspace[],
  reads: Readonly<Record<string, readonly string[]>> = READS
): string[] => {
  const all = workspaces.map(({ dir }) => dir);
  const affected = new Set<string>();
  for (const path of changed) {
    const owner = all.find((dir) => isUnder(path, dir));
    if (owner) {
      affected.add(owner);
    } else if (!READ_ONLY_BY_READERS.some((pattern) => pattern.test(path))) {
      return all;
    }
  }
  // Sets visit what's added while they are walked, so this reaches the
  // dependents of dependents too.
  for (const dir of affected) {
    for (const workspace of workspaces) {
      if (workspace.dependsOn.includes(dir)) {
        affected.add(workspace.dir);
      }
    }
  }
  // Reading a file doesn't change the reader, so its dependents stay out.
  for (const [dir, folders] of Object.entries(reads)) {
    if (
      changed.some((path) => folders.some((folder) => isUnder(path, folder)))
    ) {
      affected.add(dir);
    }
  }
  return all.filter((dir) => affected.has(dir));
};

export class ChangesUnknown extends Data.TaggedError("ChangesUnknown")<{
  readonly message: string;
}> {}

const git = Effect.fnUntraced(function* (root: string, args: string[]) {
  const result = yield* runCommand(["git", ...args], {
    cwd: root,
    timeoutMs: 60_000,
  });
  if (result.exitCode !== 0) {
    return yield* new ChangesUnknown({
      message: `git ${args.join(" ")} failed: ${result.stderr}`,
    });
  }
  return result.stdout;
});

/**
 * Every file that differs from where this branch left origin/main, committed
 * or not. Local `main` stands in where origin/main was never fetched.
 */
export const changedFiles = Effect.fn("changedFiles")(function* (root: string) {
  const base = (yield* git(root, ["merge-base", "HEAD", "origin/main"]).pipe(
    Effect.catchTag("ChangesUnknown", () =>
      git(root, ["merge-base", "HEAD", "main"])
    )
  )).trim();
  const listed = yield* Effect.all([
    git(root, ["diff", "--name-only", "--no-renames", "-z", base]),
    git(root, ["ls-files", "--others", "--exclude-standard", "-z"]),
  ]);
  return {
    base,
    files: listed.flatMap((out) => out.split("\0").filter(Boolean)),
  };
});
