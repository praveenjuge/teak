import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

const ROOT = join(import.meta.dir, "../..");

const ROOTED = /^(?:apps|packages|scripts|\.agents|\.claude|\.github)\//;
const UNCHECKED =
  /[*<>{}…]|\.\.\.|\.agents\/\.state\/|\/(?:\.output|\.e2e|node_modules|dist)(?:\/|$)|\.env|\.dev\.vars/;

const trackedFiles = (pattern: string): string[] => {
  const git = Bun.spawnSync(["git", "ls-files", "-z", pattern], { cwd: ROOT });
  if (git.exitCode !== 0) {
    throw new Error(`git ls-files ${pattern} failed: ${git.stderr.toString()}`);
  }
  return git.stdout.toString().split("\0").filter(Boolean);
};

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
  ["guides", "runbooks"]
    .flatMap((folder) => trackedFiles(`:(glob).agents/${folder}/*.md`))
    .sort();

export const rootedPaths = (markdown: string): string[] =>
  [...markdown.matchAll(/`([^`\s]+)`/g)]
    .map((match) =>
      (match[1] ?? "").replace(/:\d[\d–-]*$/, "").replace(/[.,:;]+$/, "")
    )
    .filter((path) => ROOTED.test(path) && !UNCHECKED.test(path));

describe("agent guide paths", () => {
  test("finds rooted paths and skips placeholders", () => {
    expect(
      rootedPaths(
        "Read `apps/web/AGENTS.md`, `.agents/plans/<file>.md`, `src/index.ts`, `packages/tests/.e2e/x` and `packages/sdk/dist`."
      )
    ).toEqual(["apps/web/AGENTS.md"]);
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

  test("the agent index links each guide, runbook, agent and skill", () => {
    const index = readFileSync(join(ROOT, ".agents/README.md"), "utf8");
    const links = new Set(
      [...index.matchAll(/\]\(([^)]+)\)/g)].map((match) => match[1])
    );
    const pages = trackedFiles(":(glob).agents/**/*.md").filter(
      (path) => !path.includes("/features/") && path !== ".agents/README.md"
    );
    expect(
      pages.filter((path) => !links.has(path.slice(".agents/".length)))
    ).toEqual([]);
    for (const link of links) {
      if (link && !link.includes("://")) {
        expect(existsSync(join(ROOT, ".agents", link)), link).toBe(true);
      }
    }
  });

  test("finds the guides that record a review date", () => {
    expect(reviewedGuides().length).toBeGreaterThan(0);
  });

  test.each(reviewedGuides())("%s says when it was last reviewed", (file) => {
    expect(readFileSync(join(ROOT, file), "utf-8")).toMatch(
      /^Last reviewed: \d{4}-\d{2}-\d{2}$/m
    );
  });

  test.each(guideFiles())("every repository path in %s exists", (file) => {
    const missing = rootedPaths(readFileSync(join(ROOT, file), "utf-8")).filter(
      (path) =>
        !(
          existsSync(join(ROOT, path)) ||
          existsSync(join(ROOT, dirname(file), path))
        )
    );
    expect(missing, `${file} points at missing paths`).toEqual([]);
  });
});
