import { describe, expect, test } from "bun:test";
import { needsGuard } from "./fix-guard.ts";

const FIX = "fix(web): keep the focus after a tag goes";
const CODE = "apps/web/src/screens/TagsView.ts";

describe("needsGuard", () => {
  test("a fix to code alone needs one", () => {
    expect(needsGuard(FIX, [CODE])).toBe(true);
    expect(needsGuard("fix!: stop", ["apps/apple/Teak/App.swift"])).toBe(true);
    expect(needsGuard(`${FIX}\n\nNo guard: x`, [CODE])).toBe(true);
  });

  test.each([
    "apps/web/src/lib/__tests__/tags.test.ts",
    "apps/apple/Packages/TeakKit/Tests/TeakCoreTests/TagTests.swift",
    "apps/android/app/src/test/kotlin/TagsTest.kt",
    "e2e/src/web/tags.e2e.ts",
    "scripts/lint/plugin.ts",
    "bunfig.toml",
    "tsconfig.effect.json",
    ".github/workflows/daily.yml",
  ])("%s is one", (guard) => {
    expect(needsGuard(FIX, [CODE, guard])).toBe(false);
  });

  test("a reason, another kind of commit and a fix with no code don't", () => {
    expect(
      needsGuard(`${FIX}\n\nNo guard: only a real iPhone shows it`, [CODE])
    ).toBe(false);
    expect(needsGuard("feat(web): add tags", [CODE])).toBe(false);
    expect(needsGuard("fix(deps): update ws", ["bun.lock"])).toBe(false);
  });
});
