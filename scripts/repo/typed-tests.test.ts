import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { typecheckProjects } from "./check-types.ts";

const ROOT = join(import.meta.dir, "../..");

/**
 * A test's doubles are types too: unchecked, they keep passing after the code
 * they stand in for has changed. These test files still aren't checked, and
 * the lists may only get shorter.
 */
const UNCHECKED = {
  "apps/backend/tsconfig.test.json": 64,
  "apps/raycast/tsconfig.json": 2,
  "apps/web/tsconfig.json": 31,
};

const excludedTests = (config: string): string[] =>
  [
    ...(/"exclude": \[([^\]]*)\]/
      .exec(readFileSync(join(ROOT, config), "utf8"))?.[1]
      ?.matchAll(/"([^"]+)"/g) ?? []),
  ]
    .map(([, path]) => path ?? "")
    .filter((path) => path !== "node_modules" && path !== "dist");

describe("test files are type-checked", () => {
  for (const [config, most] of Object.entries(UNCHECKED)) {
    test(`${config} leaves out ${most} files at most`, () => {
      const excluded = excludedTests(config);
      expect(excluded.length).toBeLessThanOrEqual(most);
      // A folder or a pattern would take new tests in with it.
      expect(
        excluded.filter(
          (path) =>
            !/\.test\.tsx?$/.test(path) ||
            !existsSync(join(ROOT, config, "..", path))
        )
      ).toEqual([]);
    });
  }

  test("the backend's typecheck includes its tests", () => {
    const { scripts } = JSON.parse(
      readFileSync(join(ROOT, "apps/backend/package.json"), "utf8")
    ) as { scripts: Record<string, string> };
    expect(typecheckProjects(scripts.typecheck ?? "")).toContain(
      "tsconfig.test.json"
    );
  });
});
