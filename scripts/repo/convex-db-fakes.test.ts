import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "../..");

const FAKES_QUERY_BUILDER = /\bwith(?:Search)?Index\s*:/;

// Bun tests written before edge tests existed. Port one to
// packages/convex/edge and drop it from this list; never add to it.
const LEGACY = [
  "packages/convex/__tests__/accountDeletion/cards.test.ts",
  "packages/convex/__tests__/admin.test.ts",
  "packages/convex/__tests__/apiKeys.test.ts",
  "packages/convex/__tests__/auth.test.ts",
  "packages/convex/__tests__/authProfile.test.ts",
  "packages/convex/__tests__/card/cardUsage.test.ts",
  "packages/convex/__tests__/card/createCard.test.ts",
  "packages/convex/__tests__/card/getCard.test.ts",
  "packages/convex/__tests__/card/listQuery.test.ts",
  "packages/convex/__tests__/card/updateCard.test.ts",
  "packages/convex/__tests__/card/uploadCard.test.ts",
  "packages/convex/__tests__/helpers/session.test-utils.ts",
  "packages/convex/__tests__/linkMetadata.test.ts",
  "packages/convex/__tests__/publicApi.test.ts",
  "packages/convex/__tests__/publicApi/search.test.ts",
  "packages/convex/__tests__/search/searchCards.test.ts",
];

const fakingFiles = (): string[] =>
  spawnSync(
    "git",
    [
      "ls-files",
      "--cached",
      "--others",
      "--exclude-standard",
      "packages/convex/__tests__",
    ],
    { cwd: ROOT, encoding: "utf8" }
  )
    .stdout.split("\n")
    .filter(
      (file) =>
        file.endsWith(".ts") &&
        existsSync(join(ROOT, file)) &&
        FAKES_QUERY_BUILDER.test(readFileSync(join(ROOT, file), "utf8"))
    )
    .sort();

describe("Convex tests read a real database", () => {
  test("no new Bun test fakes ctx.db query builders", () => {
    expect(
      fakingFiles().filter((file) => !LEGACY.includes(file)),
      "This test fakes withIndex/withSearchIndex, so it passes whatever the query does. Test it against the real schema with convex-test in packages/convex/edge/<same path>: newBackend, signIn and insertTestCard from edge/helpers.testUtils.ts (see edge/card/findDuplicateCard.test.ts)."
    ).toEqual([]);
  });

  test("the legacy list only holds files that still fake ctx.db", () => {
    const faking = fakingFiles();
    expect(
      LEGACY.filter((file) => !faking.includes(file)),
      "These no longer fake ctx.db query builders. Remove them from LEGACY in scripts/repo/convex-db-fakes.test.ts."
    ).toEqual([]);
  });
});
