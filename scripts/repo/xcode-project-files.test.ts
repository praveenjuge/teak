import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";

// The Xcode project lists every Swift file. `swift test` doesn't read that list,
// so a file missing from it passes the tests and breaks the app's build.

const APPLE = join(import.meta.dir, "../../apps/apple");
const PACKAGE_ONLY = /^Packages\/TeakKit\/(?!Sources\/)|^scripts\/|\.build\//;

test("the Xcode project builds every Swift file (apps/apple/scripts/generate-project.sh)", () => {
  const project = readFileSync(
    join(APPLE, "Teak.xcodeproj/project.pbxproj"),
    "utf8"
  );
  const built = new Set(
    [...project.matchAll(/\/\* (\S+\.swift) in Sources \*\/,/g)].map(
      ([, name]) => name
    )
  );
  const onDisk = new Set(
    [...new Bun.Glob("**/*.swift").scanSync(APPLE)]
      .filter((file) => !PACKAGE_ONLY.test(file))
      .map((file) => basename(file))
  );
  expect(onDisk.size).toBeGreaterThan(50);
  expect([...built].sort()).toEqual([...onDisk].sort());
});
