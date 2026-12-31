import { expect, test } from "bun:test";
import { join } from "node:path";
import { testFlags, testsToRepeat } from "./repeat-changed-tests.ts";

test("groups changed tests by workspace and leaves out what needs Docker", () => {
  expect(
    testsToRepeat(
      [
        "apps/web/src/lib/tags.ts",
        "apps/web/src/lib/__tests__/tags.test.ts",
        "apps/raycast/src/__tests__/form.test.tsx",
        "apps/backend/container/test/media.test.ts",
        "apps/backend/src/rendering.test.ts",
        "e2e/src/web/tags.e2e.ts",
        "scripts/lint/plugin.test.ts",
      ],
      ["apps/backend", "apps/raycast", "apps/web", "e2e", "scripts"]
    )
  ).toEqual([
    { dir: "apps/raycast", files: ["./src/__tests__/form.test.tsx"] },
    { dir: "apps/web", files: ["./src/lib/__tests__/tags.test.ts"] },
    { dir: "scripts", files: ["./lint/plugin.test.ts"] },
  ]);
});

test("passes on the flags of the workspace's own test script", () => {
  const root = join(import.meta.dir, "../..");
  expect(testFlags(root, "apps/web")).toEqual([
    "--parallel",
    "--conditions",
    "development",
    "--dots",
  ]);
  expect(testFlags(root, "apps/cli")).toContain("20000");
});
