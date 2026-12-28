import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";

const ROOT = join(import.meta.dir, "../..");

const ROOTED = /^(?:apps|packages|scripts|\.agents|\.claude|\.github)\//;
const WORKSPACE_ROOTED = /^(?:src|migrations|container|fetcher)\//;
const UNCHECKED =
  /[*<>{}…]|\.\.\.|\.agents\/\.state\/|\/(?:\.output|\.e2e|node_modules|dist)(?:\/|$)|\.env|\.dev\.vars/;

const trackedFiles = (pattern: string): string[] => {
  const git = Bun.spawnSync(["git", "ls-files", "-z", pattern], { cwd: ROOT });
  if (git.exitCode !== 0) {
    throw new Error(`git ls-files ${pattern} failed: ${git.stderr.toString()}`);
  }
  return git.stdout.toString().split("\0").filter(Boolean);
};

/**
 * Every tracked or staged file and its folders. A file that exists only in
 * this checkout (ignored, or not added yet) is missing from everyone else's.
 */
export const committedPaths = (files: readonly string[]): Set<string> => {
  const paths = new Set<string>();
  for (const file of files) {
    for (let path = file; path !== "."; path = dirname(path)) {
      paths.add(path);
    }
  }
  return paths;
};
/** Ignored on purpose: every install writes them (repo/postinstall-generate.ts). */
const GENERATED = [
  "apps/extension/theme.css",
  "apps/extension/public/_locales",
];
const COMMITTED = committedPaths([...trackedFiles("."), ...GENERATED]);
const isCommitted = (path: string): boolean =>
  COMMITTED.has(normalize(path).replace(/\/$/, ""));

const guideFiles = (): string[] =>
  [
    ...trackedFiles("*AGENTS.md"),
    ...trackedFiles(":(glob).agents/**/*.md").filter(
      (file) =>
        !file.startsWith(".agents/skills/") ||
        /^\.agents\/skills\/(?:teak-[^/]+|verify-teak)\/SKILL\.md$/.test(file)
    ),
    ...trackedFiles(":(glob)apps/docs/content/docs/(open-source)/*.mdx"),
  ].sort();

const reviewedGuides = (): string[] =>
  trackedFiles(":(glob).agents/runbooks/*.md").sort();

export const rootedPaths = (markdown: string, rooted = ROOTED): string[] =>
  [...markdown.matchAll(/`([^`\s]+)`/g)]
    .map((match) =>
      (match[1] ?? "").replace(/:\d[\d–-]*$/, "").replace(/[.,:;]+$/, "")
    )
    .filter((path) => rooted.test(path) && !UNCHECKED.test(path));

describe("agent guide paths", () => {
  test("finds rooted paths and skips placeholders", () => {
    expect(
      rootedPaths(
        "Read `apps/web/AGENTS.md`, `.agents/plans/<file>.md`, `src/index.ts`, `packages/tests/.e2e/x` and `packages/sdk/dist`."
      )
    ).toEqual(["apps/web/AGENTS.md"]);
  });

  test("a folder counts as committed, a file only this checkout has doesn't", () => {
    const paths = committedPaths(["apps/web/src/a.ts"]);
    expect(paths.has("apps/web/src")).toBe(true);
    expect(paths.has("apps/web/local.md")).toBe(false);
  });

  test("the root guide fits in 4.5 KiB and resolves its docs pointers", () => {
    const router = readFileSync(join(ROOT, "AGENTS.md"), "utf8");
    expect(Buffer.byteLength(router)).toBeLessThanOrEqual(4608);
    for (const [, page] of router.matchAll(/`([\w-]+\.mdx)`/g)) {
      expect(
        existsSync(join(ROOT, "apps/docs/content/docs/(open-source)", page)),
        page
      ).toBe(true);
    }
  });

  test("the root guide names each runbook and skill", () => {
    const router = readFileSync(join(ROOT, "AGENTS.md"), "utf8");
    const pages = trackedFiles(":(glob).agents/**/*.md").filter(
      (path) => !path.includes("/features/")
    );
    expect(pages.length).toBeGreaterThan(0);
    expect(
      pages.filter((path) => {
        const skill = path.match(/^\.agents\/skills\/([^/]+)\/SKILL\.md$/)?.[1];
        return !(
          router.includes(`\`${path}\``) ||
          (skill !== undefined && router.includes(`\`${skill}\``))
        );
      })
    ).toEqual([]);
  });

  test("finds the guides that record a review date", () => {
    expect(reviewedGuides().length).toBeGreaterThan(0);
  });

  test.each(reviewedGuides())("%s says when it was last reviewed", (file) => {
    expect(readFileSync(join(ROOT, file), "utf-8")).toMatch(
      /^Last reviewed: \d{4}-\d{2}-\d{2}$/m
    );
  });

  test("every path in the backend guide exists in the Core Worker", () => {
    const worker = join(ROOT, "apps/core-worker");
    const paths = rootedPaths(
      readFileSync(join(worker, "AGENTS.md"), "utf8"),
      WORKSPACE_ROOTED
    );
    expect(paths.length).toBeGreaterThan(20);
    expect(
      paths.filter((path) => !isCommitted(join("apps/core-worker", path)))
    ).toEqual([]);
  });

  test("the backend guide stays about one page", () => {
    expect(
      Buffer.byteLength(
        readFileSync(join(ROOT, "apps/core-worker/AGENTS.md"), "utf8")
      )
    ).toBeLessThanOrEqual(5120);
  });

  test.each(guideFiles())("every repository path in %s exists", (file) => {
    const missing = rootedPaths(readFileSync(join(ROOT, file), "utf-8")).filter(
      (path) => !(isCommitted(path) || isCommitted(join(dirname(file), path)))
    );
    expect(missing, `${file} points at missing paths`).toEqual([]);
  });
});
