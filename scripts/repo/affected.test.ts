import { existsSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { describe, expect, layer, test } from "@teak/shared/testing/effectTest";
import { Effect, FileSystem } from "effect";
import { ScriptServices } from "../lib/runtime.ts";
import {
  affectedWorkspaces,
  READS,
  readWorkspaces,
  type Workspace,
} from "./affected.ts";
import { planJobs, taskEnv } from "./run-tasks.ts";

const ROOT = join(import.meta.dir, "../..");

const workspace = (
  dir: string,
  dependsOn: string[] = [],
  scripts: string[] = ["test", "typecheck"]
): Workspace => ({
  dependsOn,
  dir,
  name: dir,
  scripts: Object.fromEntries(scripts.map((script) => [script, "true"])),
});

const SAMPLE = [
  workspace("apps/docs", [], ["build", "test"]),
  workspace("apps/web", ["packages/shared"], ["build", "test"]),
  workspace("packages/base"),
  workspace("packages/shared", ["packages/base"]),
  workspace("scripts", [], ["test", "test:repo"]),
];

const affected = (...changed: string[]) =>
  affectedWorkspaces(changed, SAMPLE, {
    "apps/docs": [".agents/skills"],
    "packages/shared": ["apps/docs/public"],
  });

describe("the workspaces a change reaches", () => {
  test("nothing, when nothing changed", () => {
    expect(affected()).toEqual([]);
  });

  test("only its own workspace, when nothing depends on it", () => {
    expect(affected("apps/docs/content/page.mdx")).toEqual(["apps/docs"]);
  });

  test("everything that depends on it, through other workspaces too", () => {
    expect(affected("packages/base/src/index.ts")).toEqual([
      "apps/web",
      "packages/base",
      "packages/shared",
    ]);
  });

  test("what reads the file, but not what depends on the reader", () => {
    expect(affected("apps/docs/public/logo.svg")).toEqual([
      "apps/docs",
      "packages/shared",
    ]);
    expect(affected(".agents/skills/teak/SKILL.md")).toEqual(["apps/docs"]);
  });

  test("every workspace, for the root files they all build on", () => {
    const all = SAMPLE.map(({ dir }) => dir);
    for (const path of ["bun.lock", "package.json", "tsconfig.effect.json"]) {
      expect(affected(path)).toEqual(all);
    }
    expect(affected("a-new-root-file.json")).toEqual(all);
  });

  test("none, for a root file only the repo checks read", () => {
    expect(affected("README.md", ".github/workflows/e2e.yml")).toEqual([]);
  });

  test("a folder whose name starts the same is another workspace", () => {
    expect(affected("scripts-old/a.ts")).toHaveLength(SAMPLE.length);
  });
});

describe("the jobs to run", () => {
  const names = (tasks: string[], only?: string[]) =>
    planJobs(tasks, SAMPLE, only)
      .map(({ dir, task }) => `${dir} ${task}`)
      .sort();

  test("are the tasks the chosen workspaces have", () => {
    expect(names(["typecheck", "test"], ["apps/web"])).toEqual([
      "apps/web test",
    ]);
  });

  test("include the repo checks whatever changed", () => {
    expect(names(["test", "test:repo"], [])).toEqual(["scripts test:repo"]);
  });

  test("build the docs once, as part of the web app", () => {
    expect(names(["build"])).toEqual(["apps/web build"]);
  });
});

test("Teak's settings in the shell reach a build and nothing else", () => {
  const shell = { HOME: "/home/a", VITE_PUBLIC_API_URL: "https://a.test" };
  expect(taskEnv("test", shell)).toEqual({ HOME: "/home/a" });
  expect(taskEnv("build", shell)).toEqual(shell);
});

test("a commit's own index doesn't reach the git commands of the checks", () => {
  const hook = { GIT_INDEX_FILE: ".git/index.lock", HOME: "/home/a" };
  expect(taskEnv("test:repo", hook)).toEqual({ HOME: "/home/a" });
});

// A file one workspace reads in another, that neither its package.json nor
// READS names, could change without `bun run verify` running its checks.
const OUTSIDE =
  /"((?:(?:\.\.\/)+|(?:\.agents|apps|packages|plugins)\/)[^"$*\n]+)"/g;
const SOURCES = ["**/*.{ts,tsx,mts}", "!**/node_modules/**"];

// Tests under scripts/repo run whatever changed, so only what those files
// import counts, for the type check.
const REPO_CHECKS = "scripts/repo/";

const under = (path: string, folder: string) =>
  path === folder || path.startsWith(`${folder}/`);

/** The committed files and folders; what a tool writes there doesn't count. */
const committedPaths = (): Set<string> => {
  const listed = Bun.spawnSync(["git", "ls-files", "-z"], { cwd: ROOT });
  const paths = new Set<string>();
  for (const file of listed.stdout.toString().split("\0").filter(Boolean)) {
    for (let path = file; path !== "."; path = dirname(path)) {
      paths.add(path);
    }
  }
  return paths;
};

const outsideReads = (file: string, source: string): string[] =>
  [...source.matchAll(OUTSIDE)]
    .map(([, path = ""]) => path)
    .filter((path) => path.startsWith("../") || !file.startsWith(REPO_CHECKS))
    .map((path) =>
      path.startsWith("../")
        ? relative(ROOT, join(ROOT, dirname(file), path))
        : path.replace(/\/$/, "")
    );

layer(ScriptServices, { excludeTestServices: true })((it) => {
  it.effect(
    "every file a workspace reads outside itself is accounted for",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const workspaces = yield* readWorkspaces(ROOT);
        const committed = committedPaths();
        const missed: string[] = [];
        for (const { dir } of workspaces) {
          const covered = [
            ...(READS[dir] ?? []),
            // The workspaces it depends on, whose changes already reach it.
            ...workspaces
              .map((other) => other.dir)
              .filter((other) =>
                affectedWorkspaces([`${other}/a`], workspaces, {}).includes(dir)
              ),
          ];
          // A workspace's folder on its own only starts a longer path.
          const starts = new Set(workspaces.map((other) => other.dir));
          for (const file of yield* fs.glob(SOURCES, {
            root: join(ROOT, dir),
          })) {
            const path = join(dir, file);
            const source = yield* fs.readFileString(join(ROOT, path));
            for (const read of outsideReads(path, source)) {
              const found = ["", ".ts", ".tsx"]
                .map((end) => read + end)
                .find((candidate) => committed.has(candidate));
              if (
                found?.includes("/") &&
                !starts.has(found) &&
                !covered.some((folder) => under(found, folder))
              ) {
                missed.push(`${path} reads ${found}`);
              }
            }
          }
        }
        expect(missed).toEqual([]);
      })
  );

  it.effect("READS names workspaces and files that exist", () =>
    Effect.gen(function* () {
      const dirs = (yield* readWorkspaces(ROOT)).map(({ dir }) => dir);
      expect(Object.keys(READS).filter((dir) => !dirs.includes(dir))).toEqual(
        []
      );
      expect(
        Object.values(READS)
          .flat()
          .filter((path) => !existsSync(join(ROOT, path)))
      ).toEqual([]);
    })
  );
});
