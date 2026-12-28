import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// packages/shared once held 57 loose files. Each goes in the folder for its
// subject, and workspaces.mdx says what each folder is for.

const ROOT = join(import.meta.dir, "../..");
const SHARED = join(ROOT, "packages/shared");
const entries = readdirSync(SHARED, { withFileTypes: true });

test("shared keeps no loose files but its constants, types and index", () => {
  expect(
    entries
      .filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
      .map(({ name }) => name)
      .sort()
  ).toEqual(["constants.ts", "index.ts", "types.ts"]);
});

test("the workspaces guide lists every folder of shared", () => {
  const guide = readFileSync(
    join(ROOT, "apps/docs/content/docs/(open-source)/workspaces.mdx"),
    "utf8"
  );
  const section = guide.split("## Shared code")[1]?.split("\n## ")[0] ?? "";
  const listed = [...section.matchAll(/^\| `([\w-]+)` \|/gm)].map(
    ([, name]) => name
  );
  expect(listed.sort()).toEqual(
    entries
      .filter(
        (entry) =>
          entry.isDirectory() &&
          !["__tests__", "node_modules"].includes(entry.name)
      )
      .map(({ name }) => name)
      .sort()
  );
});
