import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "../..");

/** The most words a guide may have when it isn't listed below. */
const DEFAULT_LIMIT = 1500;

/** Guides that need more, each with about a tenth of room to grow. */
const LIMITS: Record<string, number> = {
  ".agents/runbooks/analytics.md": 2000,
  ".agents/runbooks/operations.md": 2050,
  ".agents/runbooks/releases.md": 4700,
  ".agents/skills/verify-teak/features/apps.md": 3950,
  ".agents/skills/verify-teak/features/backend.md": 3400,
  ".agents/skills/verify-teak/features/web.md": 7750,
  "apps/docs/content/docs/(open-source)/architecture.mdx": 1800,
  "apps/docs/content/docs/(open-source)/development.mdx": 3600,
  "apps/docs/content/docs/(open-source)/self-hosting.mdx": 2250,
  "apps/docs/content/docs/(open-source)/testing.mdx": 3950,
  "apps/docs/content/docs/(open-source)/translating.mdx": 2100,
  "apps/docs/content/docs/(open-source)/workspaces.mdx": 5700,
  "apps/docs/content/docs/features.mdx": 4550,
};

const guides = (): string[] => {
  const git = Bun.spawnSync(
    [
      "git",
      "ls-files",
      "-z",
      "*AGENTS.md",
      ":(glob).agents/**/*.md",
      ":(glob)apps/docs/content/docs/(open-source)/*.mdx",
      "apps/docs/content/docs/features.mdx",
    ],
    { cwd: ROOT }
  );
  if (git.exitCode !== 0) {
    throw new Error(`git ls-files failed: ${git.stderr.toString()}`);
  }
  return git.stdout.toString().split("\0").filter(Boolean).sort();
};

const countWords = (text: string): number =>
  text.split(/\s+/).filter(Boolean).length;

const tooLong = (path: string, text: string): string | null => {
  const limit = LIMITS[path] ?? DEFAULT_LIMIT;
  const words = countWords(text);
  return words > limit
    ? `${path} has ${words} words, over its limit of ${limit}. Cut what a test already holds or nobody needs any more; raise the limit in scripts/repo/guide-length.test.ts only when all of it is needed.`
    : null;
};

describe("Guide length", () => {
  test("every guide stays within its word limit", () => {
    const problems = guides()
      .map((path) => tooLong(path, readFileSync(join(ROOT, path), "utf8")))
      .filter((problem) => problem !== null);
    expect(problems).toEqual([]);
  });

  test("every listed limit belongs to a guide that needs it", () => {
    const paths = new Set(guides());
    expect(
      Object.entries(LIMITS)
        .filter(([path, limit]) => !paths.has(path) || limit <= DEFAULT_LIMIT)
        .map(([path]) => path)
    ).toEqual([]);
  });

  test("a guide one word over its limit is named", () => {
    const words = (count: number): string => "word ".repeat(count);
    expect(tooLong("new/AGENTS.md", words(DEFAULT_LIMIT))).toBeNull();
    expect(tooLong("new/AGENTS.md", words(DEFAULT_LIMIT + 1))).toContain(
      "new/AGENTS.md has 1501 words, over its limit of 1500."
    );
  });
});
